"""A PM's tokens on its code hosts (docs/agent-git-access-plan.md §1, §3.1, §4 Runtime): the tenant owner gave the PM
its own identity on a GitHub or Azure DevOps connector (sealed for it: a GitHub App, or an Entra service principal);
the runtime mints 1-hour tokens from it and renews them before they end. Nothing long-lived (the app's private key, the
principal's secret) ever leaves the runtime; the agent's terminal sees only the current token.

Where the tokens are used:
- git over HTTPS: a git credential helper the runtime writes (`~/.fleet/bin/git-credential-fleet`, in ~/.gitconfig).
  GitHub: username `x-access-token`, the installation token as password. Azure DevOps: the Entra access token as the
  password of Basic auth (any username), as Git Credential Manager does for Azure Repos; one helper for both hosts, so
  a renewed token is read at each git call (an `http.extraHeader` would hold a stale one).
- the hosts' CLIs in the terminal: `gh` and `az` in ~/.fleet/bin (first on the PATH, from ~/.bashrc) read the current
  token at each call: gh gets it as GH_TOKEN; az gets it as AZURE_DEVOPS_EXT_PAT, which `az devops`/`az repos`/`az
  pipelines` send as Basic auth (an Entra token there works where the organization takes it; a PAT is not made). For
  the REST API, `azure-devops-token` prints the current token: `curl -H "Authorization: Bearer $(azure-devops-token)"`
  (the same for `az devops invoke`'s fallback). AZURE_DEVOPS_TOKEN and GH_TOKEN are also exported when a shell starts.
- the connector's MCP server: connectors.py uses the token instead of any connection the agent made (Authorization:
  Bearer for a URL server, the catalog's environment variable for a server it runs).
"""

from __future__ import annotations

import base64
import calendar
import json
import os
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from . import agent_user
from .git_key import write_private

GITHUB, AZURE = "GITHUB", "AZURE_DEVOPS"
GITHUB_API = "https://api.github.com"
ENTRA_LOGIN = "https://login.microsoftonline.com"
#-- Azure DevOps' resource id in Entra: a token for it reaches every organization the principal is in
AZURE_DEVOPS_SCOPE = "499b84ac-1321-427f-aa17-267ca6975798/.default"
#-- a token is renewed when this little of it is left, and a failed mint is tried again after a while
RENEW_BEFORE_S = 10 * 60
RETRY_S = 60
JWT_LIFETIME_S = 9 * 60
TOKEN_FILES = {GITHUB: "github-token", AZURE: "azure-devops-token"}
BASHRC_LINE = '[ -f "$HOME/.fleet/env.sh" ] && . "$HOME/.fleet/env.sh"  # the runtime\'s host tokens'


class MintError(Exception):
    pass


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def app_jwt(app_id: str, private_key_pem: str, now: float | None = None) -> str:
    """A GitHub App's JWT (RS256 with its private key): issued a minute back (clock drift), valid under ten minutes."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    now = int(time.time() if now is None else now)
    header = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(json.dumps({"iat": now - 60, "exp": now + JWT_LIFETIME_S, "iss": str(app_id)}, separators=(",", ":")).encode())
    key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
    signature = key.sign(f"{header}.{payload}".encode("ascii"), padding.PKCS1v15(), hashes.SHA256())  # type: ignore[union-attr, call-arg]
    return f"{header}.{payload}.{b64url(signature)}"


def _post(url: str, data: bytes, headers: dict[str, str], timeout: float = 30) -> dict:
    request = urllib.request.Request(url, data=data, method="POST", headers={"user-agent": "fleet-runtime", **headers})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode() or "{}")
    except urllib.error.HTTPError as error:
        #-- the status and the host's error code only: its body may echo what was sent
        try:
            code = str((json.loads(error.read().decode() or "{}") or {}).get("error") or "")[:60]
        except ValueError:
            code = ""
        raise MintError(f"HTTP {error.code}{' ' + code if code else ''}") from None
    except (urllib.error.URLError, OSError, ValueError) as error:
        raise MintError(type(error).__name__) from None


def mint_github(identity: dict, post: Callable[..., dict] = _post) -> tuple[str, float]:
    """An installation token (ghs_…, an hour) from the app's JWT; its value and when it ends (epoch seconds)."""
    app_id, key, installation = str(identity.get("appId") or ""), str(identity.get("privateKey") or ""), str(identity.get("installationId") or "")
    if not (app_id and key and installation):
        raise MintError("the GitHub App identity is incomplete")
    try:
        jwt = app_jwt(app_id, key)
    except (ValueError, TypeError) as error:
        raise MintError(f"the app's private key isn't readable ({type(error).__name__})") from None
    found = post(f"{GITHUB_API}/app/installations/{urllib.parse.quote(installation)}/access_tokens", b"",
                 {"authorization": f"Bearer {jwt}", "accept": "application/vnd.github+json", "x-github-api-version": "2022-11-28"})
    token = str(found.get("token") or "")
    if not token:
        raise MintError("GitHub gave no token")
    ends = time.time() + 3600
    if found.get("expires_at"):
        try:
            ends = calendar.timegm(time.strptime(str(found["expires_at"]), "%Y-%m-%dT%H:%M:%SZ"))
        except ValueError:
            pass
    return token, ends


def mint_azure(identity: dict, post: Callable[..., dict] = _post) -> tuple[str, float]:
    """An Entra access token for Azure DevOps (client credentials, about an hour); its value and when it ends."""
    tenant, client, secret = str(identity.get("tenantId") or ""), str(identity.get("clientId") or ""), str(identity.get("clientSecret") or "")
    if not (tenant and client and secret):
        raise MintError("the service principal identity is incomplete")
    body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client, "client_secret": secret, "scope": AZURE_DEVOPS_SCOPE}).encode()
    found = post(f"{ENTRA_LOGIN}/{urllib.parse.quote(tenant)}/oauth2/v2.0/token", body, {"content-type": "application/x-www-form-urlencoded"})
    token = str(found.get("access_token") or "")
    if not token:
        raise MintError("Entra gave no token")
    return token, time.time() + float(found.get("expires_in") or 3600)


MINTERS: dict[str, Callable[..., tuple[str, float]]] = {GITHUB: mint_github, AZURE: mint_azure}


@dataclass
class Minted:
    kind: str
    token: str
    ends: float


class HostTokens:
    """The PM's current tokens, by connector id; minted and renewed by `tend` (the loop's step), written for its terminal."""

    def __init__(self, state_dir: str, log: Callable[[str], None], post: Callable[..., dict] = _post, run: Callable[..., Any] = subprocess.run) -> None:
        self.home = os.path.join(state_dir, "home")
        self.dir = os.path.join(self.home, ".fleet")
        self.log = log
        self.post = post
        self.run = run
        self.tokens: dict[str, Minted] = {}
        self.failed_at: dict[str, float] = {}
        self.lock = threading.Lock()
        self.written: dict[str, str] = {}
        self.shell_ready = False

    def token_for(self, connector_id: str) -> str | None:
        with self.lock:
            minted = self.tokens.get(connector_id)
        return minted.token if minted and minted.ends > time.time() else None

    def values(self) -> list[str]:
        """Every current token: masked out of everything a run records."""
        with self.lock:
            return [minted.token for minted in self.tokens.values()]

    def kinds(self) -> set[str]:
        with self.lock:
            return {minted.kind for minted in self.tokens.values() if minted.ends > time.time()}

    def tend(self, connectors: list, now: float | None = None) -> bool:
        """Mints what is missing or ends soon, for each connector with this agent's identity (Offered.identity, opened);
        drops the tokens of the ones without. True when a token changed (the MCP servers' configs change with it)."""
        now = time.time() if now is None else now
        changed = False
        wanted = {item.id: item for item in connectors if getattr(item, "identity", None) and item.kind in MINTERS}
        with self.lock:
            for gone in [key for key in self.tokens if key not in wanted]:
                del self.tokens[gone]
                changed = True
        for item in wanted.values():
            with self.lock:
                current = self.tokens.get(item.id)
            if current and current.ends - now > RENEW_BEFORE_S:
                continue
            if now - self.failed_at.get(item.id, 0) < RETRY_S:
                continue
            try:
                token, ends = MINTERS[item.kind](item.identity, post=self.post)
            except MintError as error:
                self.failed_at[item.id] = now
                self.log(f"{item.name}: no token minted ({error})")
                continue
            with self.lock:
                self.tokens[item.id] = Minted(item.kind, token, ends)
            self.failed_at.pop(item.id, None)
            changed = True
            self.log(f"{item.name}: token {'renewed' if current else 'minted'}, for {int((ends - now) / 60)} minutes")
        if changed or not self.shell_ready:
            self.write()
        return changed

    # -- for the terminal ------------------------------------------------------------------------------------------------

    def current(self, kind: str) -> str:
        with self.lock:
            return next((minted.token for minted in self.tokens.values() if minted.kind == kind and minted.ends > time.time()), "")

    def write(self) -> None:
        """The token files (0600, the agent's), the helper and the CLI wrappers, ~/.bashrc sourcing env.sh, and git's
        credential helper in ~/.gitconfig: there only while there is a token."""
        try:
            os.makedirs(os.path.join(self.dir, "bin"), mode=0o700, exist_ok=True)
            agent_user.give(self.home, self.dir, os.path.join(self.dir, "bin"))
            for kind, name in TOKEN_FILES.items():
                path = os.path.join(self.dir, name)
                token = self.current(kind)
                if token and self.written.get(kind) != token:
                    write_private(path, token + "\n")
                elif not token and os.path.exists(path):
                    os.remove(path)
                self.written[kind] = token
            if not self.shell_ready:
                self.write_shell()
            self.git_helper(bool(self.kinds()))
        except OSError as error:
            self.log(f"host tokens not written for the terminal ({error})")

    def write_shell(self) -> None:
        bin_dir = os.path.join(self.dir, "bin")
        github, azure = os.path.join(self.dir, TOKEN_FILES[GITHUB]), os.path.join(self.dir, TOKEN_FILES[AZURE])

        def real(name: str, default: str) -> str:
            found = shutil.which(name, path=os.pathsep.join(part for part in os.environ.get("PATH", "").split(os.pathsep) if part and os.path.realpath(part) != os.path.realpath(bin_dir)))
            return found or default

        scripts = {
            "git-credential-fleet": (
                "#!/bin/sh\n"
                "# git's credential helper (written by the runtime): the PM's current host tokens, renewed every hour\n"
                '[ "$1" = get ] || exit 0\n'
                "host=\n"
                "while IFS='=' read -r key value; do [ -z \"$key\" ] && break; [ \"$key\" = host ] && host=$value; done\n"
                'case "$host" in\n'
                f'  github.com) file="{github}"; user=x-access-token ;;\n'
                f'  dev.azure.com|*.visualstudio.com) file="{azure}"; user=fleet ;;\n'
                "  *) exit 0 ;;\n"
                "esac\n"
                '[ -s "$file" ] || exit 0\n'
                'echo "username=$user"\n'
                'echo "password=$(cat "$file")"\n'
            ),
            "gh": (
                "#!/bin/sh\n# gh with the PM's current GitHub token (written by the runtime)\n"
                f'[ -s "{github}" ] && GH_TOKEN="$(cat "{github}")" && export GH_TOKEN\n'
                f'exec {real("gh", "/usr/bin/gh")} "$@"\n'
            ),
            "az": (
                "#!/bin/sh\n# az with the PM's current Azure DevOps token for az devops/repos/pipelines (written by the runtime)\n"
                f'[ -s "{azure}" ] && AZURE_DEVOPS_EXT_PAT="$(cat "{azure}")" && AZURE_DEVOPS_TOKEN="$AZURE_DEVOPS_EXT_PAT" && export AZURE_DEVOPS_EXT_PAT AZURE_DEVOPS_TOKEN\n'
                f'exec {real("az", "/usr/local/bin/az")} "$@"\n'
            ),
            "azure-devops-token": f'#!/bin/sh\n# the current Azure DevOps token, for Authorization: Bearer (written by the runtime)\ncat "{azure}" 2>/dev/null\n',
            "github-token": f'#!/bin/sh\n# the current GitHub token (written by the runtime)\ncat "{github}" 2>/dev/null\n',
        }
        for name, text in scripts.items():
            write_private(os.path.join(bin_dir, name), text, 0o700)
        write_private(os.path.join(self.dir, "env.sh"), (
            "# written by the runtime: its tools first, and the PM's current host tokens (also read fresh by gh, az, azure-devops-token)\n"
            f'case ":$PATH:" in *":{bin_dir}:"*) ;; *) export PATH="{bin_dir}:$PATH" ;; esac\n'
            f'[ -s "{github}" ] && GH_TOKEN="$(cat "{github}")" && export GH_TOKEN\n'
            f'[ -s "{azure}" ] && AZURE_DEVOPS_TOKEN="$(cat "{azure}")" && export AZURE_DEVOPS_TOKEN\n'
        ), 0o600)
        bashrc = os.path.join(self.home, ".bashrc")
        try:
            with open(bashrc, encoding="utf-8") as handle:
                text = handle.read()
        except OSError:
            text = ""
        if BASHRC_LINE not in text:
            write_private(bashrc, (text.rstrip("\n") + "\n" if text.strip() else "") + BASHRC_LINE + "\n", 0o644)
        self.shell_ready = True

    def git_helper(self, on: bool) -> None:
        """git's credential helper for the hosts' HTTPS remotes, in the agent's ~/.gitconfig."""
        path = os.path.join(self.home, ".gitconfig")
        helper = os.path.join(self.dir, "bin", "git-credential-fleet")
        try:
            for url in ("https://github.com", "https://dev.azure.com"):
                key = f"credential.{url}.helper"
                found = self.run(["git", "config", "--file", path, "--get-all", key], capture_output=True, text=True, check=False, timeout=10)
                there = helper in (found.stdout or "").split()
                if on and not there:
                    self.run(["git", "config", "--file", path, "--add", key, helper], capture_output=True, text=True, check=False, timeout=10)
                elif not on and there:
                    self.run(["git", "config", "--file", path, "--unset-all", key], capture_output=True, text=True, check=False, timeout=10)
            if on and os.path.exists(path):
                agent_user.give(path)
        except (OSError, subprocess.SubprocessError) as error:
            self.log(f"git's credential helper not set ({error})")
