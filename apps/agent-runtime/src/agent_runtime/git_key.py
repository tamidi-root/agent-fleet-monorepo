"""An agent's SSH key for git (docs/agent-git-access-plan.md §1, §1.1; docs/connector-sign-in-plan.md §6): an engineer's,
and a PM's (to push a revert, read code; its pull requests go through the code host's MCP server). The tenant owner made it in their browser,
sealed for the company key and the agent; the runtime opens it and sets it up in the agent's home, so its terminal's
git reaches GitHub and Azure DevOps with it. Fetched at start and again when the config's gitKeyVersion changes (made,
replaced, marked added, widened to a new computer); removed when there is none or it is marked to remove.

The agent's git identity (user.name its name, a no-reply address) is set for every role: commits carry the agent's
name, never the key's owner's.
"""

from __future__ import annotations

import os
import subprocess
import threading
from collections.abc import Callable
from typing import Any

from . import agent_user

ENGINEER = "ENGINEER"
PROJECT_MANAGER = "PROJECT_MANAGER"
#-- the roles that have a git key
GIT_ROLES = (ENGINEER, PROJECT_MANAGER)
KEY_NAME = "agent_git_key"
KNOWN_HOSTS_NAME = "known_hosts_fleet"
#-- the marked part of ~/.ssh/config the runtime owns; the rest of the file is the agent's
BLOCK_START = "# fleet: the agent's git key (written by the runtime, don't edit)"
BLOCK_END = "# fleet: end"
#-- a no-reply address: the agents have no email (`.invalid` is reserved, RFC 2606: it never reaches anyone)
NO_REPLY_DOMAIN = "agents.noreply.invalid"
CHECK_TIMEOUT_S = 30

#-- The hosts' published SSH host keys, pinned (StrictHostKeyChecking yes): a host presenting any other key is refused.
#-- GitHub: docs.github.com "GitHub's SSH key fingerprints" (also https://api.github.com/meta, ssh_keys): ED25519
#-- SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU, ECDSA SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM,
#-- RSA SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s.
#-- Azure DevOps: learn.microsoft.com "Use SSH key authentication" (Azure Repos), RSA
#-- SHA256:ohD8VZEXGWo6Ez8GSEJQ9WpafgLFsOfLOtGGQCQo6Og. The keys below were checked against those fingerprints (2026-12-06).
KNOWN_HOSTS = (
    "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
    "github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=",
    "github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/"
    "C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+"
    "wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+"
    "2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk=",
    "ssh.dev.azure.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7Hr1oTWqNqOlzGJOfGJ4NakVyIzf1rXYd4d7wo6jBlkLvCA4odBlL0mDUyZ0/QUfTTqeu+tm22gOsv+VrVTMk6vwRU75gY/"
    "y9ut5Mb3bR5BV58dKXyq9A9UeB5Cakehn5Zgm6x1mKoVyf+FFn26iYqXJRgzIZZcZ5V6hrE0Qg39kZm4az48o0AUbf6Sp4SLdvnuMa2sVNwHBboS7EJkm57XQPVU3/QpyNLHbWDdzwtrlS+ez30S3AdYhLKEOxAG8weOnyrtLJ"
    "AUen9mTkol8oII1edf7mWWbWVf0nBmly21+nZcmCTISQBtdcyPaEno7fFQMDD26/s0lfKob4Kw8H",
)
HOSTS = ("github.com", "ssh.dev.azure.com")


def git_key_context(tenant_id: str, agent_id: str, ref: str) -> str:
    #-- shared/common/src/project-content.ts contentContext.agentGitKey
    return f"{tenant_id}/agent/{agent_id}/git-key/{ref}"


def openssh_private(pem: str) -> tuple[str, str]:
    """The key as OpenSSH writes it (PKCS#8 PEM from the browser → OpenSSH's own format), and its public line."""
    from cryptography.hazmat.primitives import serialization

    key = serialization.load_pem_private_key(pem.encode("utf-8"), password=None)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH, serialization.NoEncryption()).decode("ascii")
    public = key.public_key().public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH).decode("ascii")
    return private, public


def write_private(path: str, text: str, mode: int = 0o600) -> None:
    """A file only its owner reads, written whole (a reader never sees half of it), then handed to the agent's user."""
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    temp = f"{path}.tmp"
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(temp, mode)
    os.replace(temp, path)
    agent_user.give(os.path.dirname(path), path)


def without_block(text: str) -> str:
    """A config file with the runtime's marked part taken out."""
    out, inside = [], False
    for line in text.splitlines():
        if line.strip() == BLOCK_START:
            inside = True
            continue
        if inside:
            if line.strip() == BLOCK_END:
                inside = False
            continue
        out.append(line)
    return "\n".join(out).strip("\n")


def remote_url(repo: Any) -> str | None:
    """A repository's SSH remote: git@github.com:owner/name.git, git@ssh.dev.azure.com:v3/org/project/name."""
    from .git_guard import AZURE, GITHUB

    if repo.host == GITHUB and repo.owner and repo.name:
        return f"git@github.com:{repo.owner}/{repo.name}.git"
    if repo.host == AZURE and repo.owner and repo.project and repo.name:
        return f"git@ssh.dev.azure.com:v3/{repo.owner}/{repo.project}/{repo.name}"
    return None


class GitKey:
    """The agent's key in its home (`state_dir/home`, the agent user's HOME): ~/.ssh/agent_git_key (0600),
    the hosts' pinned keys, and a marked block of ~/.ssh/config using them for github.com and ssh.dev.azure.com."""

    def __init__(self, state_dir: str, log: Callable[[str], None], run: Callable[..., Any] = subprocess.run) -> None:
        self.home = os.path.join(state_dir, "home")
        self.ssh_dir = os.path.join(self.home, ".ssh")
        self.log = log
        self.run = run
        #-- the gitKeyVersion set up here (None: not yet); the key's ref and where the tenant owner added it
        self.version: str | None = None
        self.ref: str | None = None
        self.added: dict[str, bool] = {}
        self.identity_set: tuple[str, str] | None = None

    @property
    def key_path(self) -> str:
        return os.path.join(self.ssh_dir, KEY_NAME)

    @property
    def config_path(self) -> str:
        return os.path.join(self.ssh_dir, "config")

    @property
    def known_hosts_path(self) -> str:
        return os.path.join(self.ssh_dir, KNOWN_HOSTS_NAME)

    def present(self) -> bool:
        return os.path.isfile(self.key_path)

    # -- the config sync -----------------------------------------------------------------------------------------------

    def sync(self, platform: Any, open_json: Callable[[dict, str], Any], config: dict, repositories: Callable[[], list] | None = None) -> None:
        """Set up (or take away) the key when its version changed, or when its files are gone (a new computer: the key
        is restored before the first git call). Engineers and PMs have one."""
        self.set_identity(str(config.get("name") or ""), str(config.get("agentId") or ""))
        if config.get("role") not in GIT_ROLES:
            if self.present():
                self.remove()
            self.version = None
            return
        version = str(config.get("gitKeyVersion") or "")
        #-- the same version as set up here: again only if its files went (a key that is gone stays gone)
        if self.version is not None and version == self.version and (self.present() or self.ref is None):
            return
        key = (platform.call("GET", "/agent-runtime/git-key") or {}).get("key") if version else None
        if not key or key.get("toRemove"):
            #-- none, or no longer to be used
            if self.present() or self.ref:
                self.remove()
            self.version = version
            return
        try:
            opened = open_json(key["privateKey"], git_key_context(str(config["tenantId"]), str(config["agentId"]), str(key["ref"])))
            private, public = openssh_private(str((opened or {}).get("privateKey") or ""))
        except Exception as error:  # noqa: BLE001 - not readable here yet (key sync widens it to a new computer): next version
            self.log(f"git key: not readable yet ({type(error).__name__})")
            return
        if key.get("publicKey") and key["publicKey"].split()[:2] != public.split()[:2]:
            self.log("git key: its private half doesn't match the public key on the platform; not set up")
            return
        self.install(private, public)
        self.version, self.ref = version, str(key["ref"])
        self.added = {"github": bool(key.get("addedGithub")), "azure": bool(key.get("addedAzure"))}
        where = [name for name, added in (("GitHub", self.added["github"]), ("Azure DevOps", self.added["azure"])) if added]
        self.log(f"git key set up ({'added on ' + ' and '.join(where) if where else 'not added on any host yet'})")
        if repositories is not None and any(self.added.values()):
            threading.Thread(target=self.check, args=(repositories() or [],), name="git-key-check", daemon=True).start()

    # -- the files -----------------------------------------------------------------------------------------------------

    def install(self, private: str, public: str) -> None:
        os.makedirs(self.ssh_dir, mode=0o700, exist_ok=True)
        os.chmod(self.ssh_dir, 0o700)
        agent_user.give(self.home, self.ssh_dir)
        write_private(self.key_path, private if private.endswith("\n") else private + "\n")
        write_private(self.key_path + ".pub", public.strip() + "\n", 0o644)
        write_private(self.known_hosts_path, "\n".join(KNOWN_HOSTS) + "\n", 0o644)
        block = "\n".join([
            BLOCK_START,
            f"Host {' '.join(HOSTS)}",
            "    User git",
            f"    IdentityFile {self.key_path}",
            "    IdentitiesOnly yes",
            f"    UserKnownHostsFile {self.known_hosts_path}",
            "    StrictHostKeyChecking yes",
            BLOCK_END,
        ])
        try:
            with open(self.config_path, encoding="utf-8") as handle:
                rest = without_block(handle.read())
        except OSError:
            rest = ""
        #-- first: ssh takes the first value it reads for each option
        write_private(self.config_path, block + "\n" + (f"\n{rest}\n" if rest else ""))

    def remove(self) -> None:
        for path in (self.key_path, self.key_path + ".pub", self.known_hosts_path):
            try:
                os.remove(path)
            except OSError:
                pass
        try:
            with open(self.config_path, encoding="utf-8") as handle:
                rest = without_block(handle.read())
            if rest:
                write_private(self.config_path, rest + "\n")
            else:
                os.remove(self.config_path)
        except OSError:
            pass
        if self.ref:
            self.log("git key removed")
        self.ref, self.added = None, {}

    def set_identity(self, name: str, agent_id: str) -> None:
        """The agent's git identity in its ~/.gitconfig (its own name, a no-reply address), unless it is set already."""
        if not name or not agent_id or self.identity_set == (name, agent_id):
            return
        path = os.path.join(self.home, ".gitconfig")
        os.makedirs(self.home, exist_ok=True)
        try:
            for key, value in (("user.name", name), ("user.email", f"{agent_id}@{NO_REPLY_DOMAIN}")):
                found = self.run(["git", "config", "--file", path, "--get", key], capture_output=True, text=True, check=False, timeout=10)
                if found.returncode == 0 and found.stdout.strip():
                    continue
                self.run(["git", "config", "--file", path, key, value], capture_output=True, text=True, check=False, timeout=10)
            agent_user.give(path)
            self.identity_set = (name, agent_id)
        except (OSError, subprocess.SubprocessError) as error:
            self.log(f"git identity not set ({error})")

    # -- the check -----------------------------------------------------------------------------------------------------

    def check(self, repos: list) -> bool | None:
        """Best effort, logged: `git ls-remote` on one of its projects' repositories with the key (on a host it is added
        to). None when there is nothing to check."""
        from .git_guard import AZURE, GITHUB

        for repo in repos:
            if not self.added.get({GITHUB: "github", AZURE: "azure"}.get(repo.host, "")):
                continue
            url = remote_url(repo)
            if not url:
                continue
            command = agent_user.run_as(["git", "ls-remote", "--heads", url])
            environment = {**os.environ, "HOME": self.home, "GIT_TERMINAL_PROMPT": "0",
                           "GIT_SSH_COMMAND": f"ssh -F {self.config_path} -o BatchMode=yes -o ConnectTimeout=15"}
            try:
                done = self.run(command, capture_output=True, text=True, check=False, timeout=CHECK_TIMEOUT_S, env=environment)
            except (OSError, subprocess.SubprocessError) as error:
                self.log(f"git key check on {repo}: couldn't run ({error})")
                return False
            if done.returncode == 0:
                self.log(f"git key check: {repo} reachable")
                return True
            said = (done.stderr or "").strip().splitlines()
            self.log(f"git key check on {repo} failed: {said[-1][:200] if said else done.returncode}")
            return False
        return None
