"""The secretary keeps the connectors' sign-ins (docs/connector-sign-in-plan.md §2–§4): only on the agent whose cards
say `keeper`. The platform never reads a secret: this computer registers the sign-in client, exchanges the tenant
owner's code, refreshes the token at three quarters of its lifetime, seals the access token for the agents allowed,
and lists what a project can pick, by calling the connector's own MCP tool (or the provider's API, with the token). Nothing here knows a provider: what
differs per connector is data in its card (signIn, pickers, serverUrl).

Run at every CONFIG signal (the console's requests, a token or readers changed) and on the main loop's tick.

Refreshing, in this order, because providers replace the refresh token on every refresh:
1. refresh;
2. write the new pair to a pending file here (`state_dir/keeper`, the runtime's own: never the agent's), so a crash
   doesn't lose it;
3. save it on the platform, replacing the version it was refreshed from;
4. a failed save is tried again, with the same tokens, at the next tick: never a second refresh meanwhile;
5. the pending file goes once saved. A 409 (another save won): the cards are read again, and the pair is dropped only
   if the platform's version is newer.

A refresh refused (`invalid_grant`), or no refresh token at all: NEEDS_SIGN_IN, the tenant owner signs in again, and is
told so at once where they are reached (a Google sign-in once ended at night, and nobody knew until an agent was stuck).
A refresh whose token lives much shorter than the one before: the sign-in itself ends then (Google ends a sign-in through
an app in testing after 7 days, whatever the refreshes): the tenant owner is told before, and it isn't refreshed again
until just before it ends.
Tokens never go into the log, a request's error or the agent's files.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .connectors import NEEDS_SIGN_IN, READ, READ_WRITE, SIGNED_IN, Offered, call_tool, connector_context, fill_template, request_context, server_config_of
from .platform import PlatformError

#-- refreshed at this share of the access token's lifetime
REFRESH_AT = 0.75
#-- the console's requests are asked for at a CONFIG signal, and at least this often
REQUESTS_EVERY_S = 300
#-- a failed refresh or save is tried again after this long
RETRY_S = 60
#-- a refreshed token living less than this share of the one before: the sign-in ends when it does
CAPPED_SHARE = 0.5
#-- a sign-in about to end is refreshed this long before, once more (in case the provider extends it after all)
BEFORE_END_S = 60
MAX_PAGES = 20
CLIENT_NAME = "Agent Fleet"
REGISTER, EXCHANGE, LIST, DEVICE, TOKEN = "REGISTER", "EXCHANGE", "LIST", "DEVICE", "TOKEN"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
#-- a device code's lifetime when the provider doesn't say (RFC 8628 leaves it to the provider; GitHub: 15 minutes)
DEVICE_EXPIRES_S = 900


class OAuthError(Exception):
    """An OAuth endpoint refused: its error code (invalid_grant…) and a short reason, never a token."""

    def __init__(self, message: str, code: str = "") -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Response:
    status: int
    headers: dict[str, str] = field(default_factory=dict)
    text: str = ""

    def json(self) -> Any:
        try:
            return json.loads(self.text or "null")
        except ValueError:
            return None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:  # noqa: ARG002 - the redirect itself is the answer
        return None


def http_request(method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None, timeout: float = 30,
                 redirects: bool = True) -> Response:
    """`redirects=False`: a redirect is the answer, with its own headers."""
    request = urllib.request.Request(url, data=body, method=method, headers={"user-agent": "fleet-runtime", **(headers or {})})
    opener = urllib.request.build_opener() if redirects else urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=timeout) as response:
            return Response(response.status, {key.lower(): value for key, value in response.headers.items()}, response.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as error:
        return Response(error.code, {key.lower(): value for key, value in (error.headers or {}).items()}, error.read().decode("utf-8", "replace"))


def first_json(text: str) -> Any:
    """An MCP tool's answer as JSON: the whole text, or else the first JSON object or array in it."""
    text = (text or "").strip()
    try:
        return json.loads(text)
    except ValueError:
        pass
    decoder = json.JSONDecoder()
    for at, char in enumerate(text):
        if char in "[{":
            try:
                return decoder.raw_decode(text, at)[0]
            except ValueError:
                continue
    raise ValueError("the answer has no JSON in it")


def dig(value: Any, path: str | None) -> Any:
    """A dotted path into a JSON value (a list's items by number); None where it doesn't lead."""
    if not path:
        return value
    for part in path.split("."):
        if isinstance(value, dict):
            value = value.get(part)
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


def well_known(url: str, name: str) -> list[str]:
    """Where a metadata document is published for a URL (RFC 8414 §3, RFC 9728 §3): the well-known name inserted
    between the host and the path, then at the host alone."""
    parts = urllib.parse.urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    path = parts.path.rstrip("/")
    return list(dict.fromkeys([f"{origin}/.well-known/{name}{path}" if path else f"{origin}/.well-known/{name}", f"{origin}/.well-known/{name}"]))


def resource_metadata_hint(header: str) -> str | None:
    """The `resource_metadata` URL a 401's WWW-Authenticate names (RFC 9728 §5.1)."""
    found = re.search(r'resource_metadata\s*=\s*"([^"]+)"', header or "") or re.search(r"resource_metadata\s*=\s*([^\s,]+)", header or "")
    return found.group(1) if found else None


def fill_args(value: Any, values: dict[str, str]) -> Any:
    """A listing's arguments with {key} filled in every string."""
    if isinstance(value, str):
        return fill_template(value, values)
    if isinstance(value, dict):
        return {key: fill_args(item, values) for key, item in value.items()}
    if isinstance(value, list):
        return [fill_args(item, values) for item in value]
    return value


def scrub(text: str, secrets: list[str | None]) -> str:
    for secret in secrets:
        if secret and len(secret) >= 4:
            text = text.replace(secret, "[secret]")
    return text


@dataclass
class Context:
    """What one round of the keeper's work uses (Keeper.tend's arguments)."""

    platform: Any
    connectors: Any
    keys: Any
    tenant_id: str
    agent_id: str
    keys_of: Callable[[list[str]], list[dict]]
    resync: Callable[[], None]


class Keeper:
    def __init__(self, state_dir: str, log: Callable[[str], None], http: Callable[..., Response] = http_request,
                 caller: Callable[[dict, str, dict], str] | None = None, now: Callable[[], float] = time.time,
                 tell: Callable[[str], None] | None = None, name_of: Callable[[str], str] | None = None) -> None:
        """`tell`: a situation for the tenant owner, said where they are reached (TaskLoop.alert_owner); `name_of`: an
        agent's name by its id."""
        self.dir = os.path.join(state_dir, "keeper")
        self.log = log
        self.tell = tell
        self.name_of = name_of or (lambda agent_id: agent_id)
        #-- per connector: the end of a sign-in the tenant owner was told of (told once)
        self.told_end: dict[str, int] = {}
        self.http = http
        self.caller = caller or (lambda config, tool, arguments: call_tool(config, tool, arguments, limit=None))
        self.now = now
        self.requests_at = 0.0
        #-- the connectorRequestsVersion whose requests were read
        self.requests_version: str | None = None
        #-- per connector: no refresh or save before this time (one failed)
        self.retry_at: dict[str, float] = {}
        self.ctx: Context | None = None

    # -- the keeper's own files (the runtime's, 0600 in a 0700 folder: never handed to the agent's user) ------------------

    def pending_path(self, connector_id: str) -> str:
        return os.path.join(self.dir, f"pending-{re.sub(r'[^A-Za-z0-9_-]', '_', connector_id)}.json")

    def device_path(self, connector_id: str) -> str:
        return os.path.join(self.dir, f"device-{re.sub(r'[^A-Za-z0-9_-]', '_', connector_id)}.json")

    def device_ids(self) -> list[str]:
        try:
            names = sorted(os.listdir(self.dir))
        except OSError:
            return []
        found = [self._read(os.path.join(self.dir, name)) for name in names if name.startswith("device-") and name.endswith(".json")]
        return [str(item["connectorId"]) for item in found if isinstance(item, dict) and item.get("connectorId")]

    def drop_device(self, connector_id: str) -> None:
        try:
            os.remove(self.device_path(connector_id))
        except OSError:
            pass

    @property
    def sealed_path(self) -> str:
        return os.path.join(self.dir, "sealed.json")

    def _write(self, path: str, value: Any) -> None:
        os.makedirs(self.dir, mode=0o700, exist_ok=True)
        os.chmod(self.dir, 0o700)
        temp = path + ".tmp"
        descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)

    @staticmethod
    def _read(path: str) -> Any:
        try:
            with open(path, encoding="utf-8") as handle:
                return json.load(handle)
        except (OSError, ValueError):
            return None

    def pending(self, connector_id: str) -> dict | None:
        found = self._read(self.pending_path(connector_id))
        return found if isinstance(found, dict) and found.get("access") else None

    def has_pending(self) -> bool:
        try:
            return any(name.startswith("pending-") and name.endswith(".json") for name in os.listdir(self.dir))
        except OSError:
            return False

    def pending_ids(self) -> list[str]:
        out = []
        try:
            names = sorted(os.listdir(self.dir))
        except OSError:
            return out
        for name in names:
            if name.startswith("pending-") and name.endswith(".json"):
                found = self._read(os.path.join(self.dir, name))
                if isinstance(found, dict) and found.get("connectorId"):
                    out.append(str(found["connectorId"]))
        return out

    def sealed(self) -> dict:
        """Per connector: the token version saved here and the agents it was sealed for."""
        found = self._read(self.sealed_path)
        return found if isinstance(found, dict) else {}

    def remember_sealed(self, connector_id: str, version: int, readers: list[str]) -> None:
        sealed = self.sealed()
        sealed[connector_id] = {"version": version, "readers": sorted(readers)}
        self._write(self.sealed_path, sealed)

    # -- the round ---------------------------------------------------------------------------------------------------------

    def tend(self, platform: Any, connectors: Any, keys: Any, tenant_id: str, agent_id: str, keys_of: Callable[[list[str]], list[dict]],
             resync: Callable[[], None], forced: bool = False, requests_version: str | None = None) -> None:
        """One round. `requests_version`: the config's connectorRequestsVersion (a hash of the requests waiting, unset
        when none waits): the requests are read when it changes, and every few minutes as a fallback."""
        self.ctx = Context(platform, connectors, keys, tenant_id, agent_id, keys_of, resync)
        now = self.now()
        #-- a pair refreshed but not saved yet: saved again first, and never refreshed meanwhile
        for connector_id in self.pending_ids():
            if now < self.retry_at.get(connector_id, 0):
                continue
            item = self.item(connector_id)
            if item is None:
                self.log(f"connector keeper: a pending token pair for {connector_id}, whose connector isn't kept here any more: dropped")
                self.drop_pending(connector_id)
                continue
            self.save(item, self.pending(connector_id) or {})
        #-- device sign-ins waiting for the tenant owner's approval: asked again at the provider's pace
        for connector_id in self.device_ids():
            self.poll_device(connector_id, now)
        changed = bool(requests_version) and requests_version != self.requests_version
        if changed or now - self.requests_at >= REQUESTS_EVERY_S:
            self.requests_at = now
            self.requests_version = requests_version
            self.take_requests()
        for connector_id in [item.id for item in self.ctx.connectors.offered if item.keeper]:
            #-- read again each time: a 409 reads the cards again
            item = self.item(connector_id)
            if item is None or self.pending(connector_id) or now < self.retry_at.get(connector_id, 0):
                continue
            self.tend_item(item, now)

    def item(self, connector_id: str) -> Offered | None:
        return next((item for item in self.ctx.connectors.offered if item.id == connector_id and item.keeper), None) if self.ctx else None

    def later(self, item: Offered) -> None:
        self.retry_at[item.id] = self.now() + RETRY_S

    def tend_item(self, item: Offered, now: float) -> None:
        """Refreshed when due; sealed again when its readers changed."""
        if item.sign_in_state != SIGNED_IN:
            return
        if item.token_expires_at is not None:
            issued = item.token_issued_at if item.token_issued_at is not None else item.token_expires_at - 3600 * 1000
            due = issued + REFRESH_AT * (item.token_expires_at - issued)
            if now * 1000 >= due:
                self.refresh(item)
                return
        if item.shared and not item.expired(now):
            self.reseal_if_needed(item)

    # -- requests from the console -----------------------------------------------------------------------------------------

    def take_requests(self) -> None:
        ctx = self.ctx
        try:
            requests = (ctx.platform.call("GET", "/agent-runtime/connector-requests") or {}).get("requests") or []
        except PlatformError as error:
            self.log(f"connector keeper: requests not read ({error})")
            return
        for request in requests:
            item = self.item(str(request.get("connectorId") or ""))
            kind = request.get("kind")
            secrets: list[str | None] = []
            try:
                if item is None:
                    raise ValueError("this computer doesn't keep that connector (or can't read it yet)")
                secrets = [item.shared, (item.refresh or {}).get("refreshToken"), (item.client or {}).get("clientSecret")]
                given = None
                if request.get("input"):
                    given = ctx.keys.open_json(request["input"], request_context(ctx.tenant_id, item.ref, request["requestRef"], "input"))
                    if isinstance(given, dict):
                        secrets += [str(given.get("code") or ""), str(given.get("verifier") or ""), str(given.get("token") or "")]
                if kind == REGISTER:
                    output = self.register(item, given or {})
                elif kind == EXCHANGE:
                    output = self.exchange(item, given or {})
                elif kind == DEVICE:
                    output = self.start_device(item)
                elif kind == TOKEN:
                    output = self.take_token(item, given or {})
                elif kind == LIST:
                    output = self.list_picker(item, str(request.get("pickerKey") or ""))
                else:
                    raise ValueError(f"unknown request {kind}")
                body: dict = {"status": "DONE"}
                if output is not None:
                    body["output"] = ctx.keys.seal_json(output, request_context(ctx.tenant_id, item.ref, request["requestRef"], "output"), [])
                self.finish(request, body)
                self.log(f"connector keeper: {kind} for {item.name} done")
            except Exception as error:  # noqa: BLE001 - every failure is the request's answer, in short and without a token
                said = scrub(f"{type(error).__name__}: {error}" if not isinstance(error, (OAuthError, ValueError)) else str(error), secrets)[:300]
                name = item.name if item else request.get("connectorId")
                self.log(f"connector keeper: {kind} for {name} failed: {said}")
                try:
                    self.finish(request, {"status": "FAILED", "error": said})
                except PlatformError as failure:
                    self.log(f"connector keeper: couldn't answer request {request.get('id')} ({failure})")

    def finish(self, request: dict, body: dict) -> None:
        """A request's answer; one already finished (409: answered before, by another round) is left as it is."""
        try:
            self.ctx.platform.call("PUT", f"/agent-runtime/connector-requests/{request['id']}", body)
        except PlatformError as error:
            if error.status != 409:
                raise
            self.log(f"connector keeper: request {request.get('id')} was already finished")

    # -- REGISTER: discover the authorization server, register a client (RFC 9728, 8414, 7591) ------------------------------

    def discover(self, server_url: str) -> dict:
        """The authorization server's metadata for an MCP server: from its protected-resource metadata (a 401's hint, then
        the well-known URL with the resource's path, then at its origin), else the server's own origin."""
        candidates: list[str] = []
        web_page = False
        try:
            probe = self.http("GET", server_url, None, {"accept": "application/json, text/event-stream"})
            hint = resource_metadata_hint(probe.headers.get("www-authenticate", "")) if probe.status == 401 else None
            if hint:
                candidates.append(hint)
            web_page = probe.status == 200 and "text/html" in probe.headers.get("content-type", "")
        except OSError:
            pass
        candidates += well_known(server_url, "oauth-protected-resource")
        issuers: list[str] = []
        for url in dict.fromkeys(candidates):
            try:
                answer = self.http("GET", url, None, {"accept": "application/json"})
            except OSError:
                continue
            found = answer.json() if answer.status == 200 else None
            if isinstance(found, dict) and isinstance(found.get("authorization_servers"), list) and found["authorization_servers"]:
                issuers = [str(issuer) for issuer in found["authorization_servers"]]
                break
        if not issuers:
            parts = urllib.parse.urlsplit(server_url)
            issuers = [f"{parts.scheme}://{parts.netloc}"]
        for issuer in issuers:
            parts = urllib.parse.urlsplit(issuer)
            origin, path = f"{parts.scheme}://{parts.netloc}", parts.path.rstrip("/")
            urls = well_known(issuer, "oauth-authorization-server") + well_known(issuer, "openid-configuration")
            if path:
                urls.append(f"{origin}{path}/.well-known/openid-configuration")
            for url in dict.fromkeys(urls):
                try:
                    answer = self.http("GET", url, None, {"accept": "application/json"})
                except OSError:
                    continue
                found = answer.json() if answer.status == 200 else None
                if isinstance(found, dict) and found.get("authorization_endpoint") and found.get("token_endpoint"):
                    return found
        if web_page:
            raise ValueError(f"{server_url} answers with a web page: it isn't an MCP server (check the server address)")
        raise ValueError(f"{server_url} publishes no sign-in details: check that it is the MCP server's address")

    def register(self, item: Offered, given: dict) -> dict:
        ctx = self.ctx
        redirect = str(given.get("redirectUri") or "")
        if not redirect:
            raise ValueError("no redirect URI to register")
        if (item.sign_in or {}).get("client") == "catalog":
            return self.save_client(item, self.catalog_client(item))
        if not item.server_url:
            raise ValueError("the connector has no server URL")
        metadata = self.discover(item.server_url)
        endpoint = metadata.get("registration_endpoint")
        if not endpoint:
            raise ValueError("the authorization server doesn't let clients register themselves")
        body = {"client_name": CLIENT_NAME, "redirect_uris": [redirect], "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"], "token_endpoint_auth_method": "none"}
        answer = self.http("POST", str(endpoint), json.dumps(body).encode(), {"content-type": "application/json", "accept": "application/json"})
        registered = answer.json()
        if answer.status not in (200, 201) or not isinstance(registered, dict) or not registered.get("client_id"):
            code = registered.get("error", "") if isinstance(registered, dict) else ""
            raise OAuthError(f"the client registration was refused (HTTP {answer.status}{', ' + code if code else ''})", str(code))
        client = {"clientId": str(registered["client_id"]), "authorizeUrl": str(metadata["authorization_endpoint"]), "tokenUrl": str(metadata["token_endpoint"]),
                  "redirectUri": redirect}
        if registered.get("client_secret"):
            client["clientSecret"] = str(registered["client_secret"])
        return self.save_client(item, client)

    def catalog_client(self, item: Offered) -> dict:
        """Our own app (the catalog's clientId, a public client): its endpoints filled from the details and, when the
        catalog says so, from a value read off a public answer first (Azure DevOps: the organization's directory)."""
        spec = item.sign_in or {}
        values = dict(item.details)
        discover = spec.get("discover") if isinstance(spec.get("discover"), dict) else None
        if discover:
            url = fill_template(str(discover.get("url") or ""), values)
            if not url.startswith("https://") or "{" in url:
                raise ValueError("the connector's details don't say where to look its directory up")
            answer = self.http("GET", url, None, {"accept": "application/json"}, redirects=False)
            found = answer.headers.get(str(discover.get("header") or "").lower(), "").strip()
            if not re.fullmatch(r"[\w.-]{1,100}", found):
                raise ValueError(f"{urllib.parse.urlsplit(url).netloc} didn't say which directory it belongs to (HTTP {answer.status}): check the organization's name")
            values[str(discover.get("key") or "")] = found
        client = {"clientId": str(spec.get("clientId") or ""),
                  "authorizeUrl": fill_template(str(spec.get("authorizeUrl") or ""), values), "tokenUrl": fill_template(str(spec.get("tokenUrl") or ""), values)}
        if not client["clientId"] or any("{" in client[key] or not client[key].startswith("https://") for key in ("authorizeUrl", "tokenUrl")):
            raise ValueError("the catalog's sign-in is incomplete for this connector")
        return client

    def save_client(self, item: Offered, client: dict) -> dict:
        ctx = self.ctx
        #-- for the tenant key and this agent (the key socket's seal always includes both)
        sealed = ctx.keys.seal_json(client, connector_context(ctx.tenant_id, item.ref, "client"), [])
        ctx.platform.call("PUT", f"/agent-runtime/connectors/{item.id}/sign-in-state", {"state": item.sign_in_state, "client": sealed})
        item.client = client
        return {"clientId": client["clientId"], "authorizeUrl": client["authorizeUrl"]}

    # -- EXCHANGE and refresh: the token endpoint ----------------------------------------------------------------------------

    @staticmethod
    def client_of(item: Offered) -> dict:
        """The client the token endpoint gets: the one saved for the connector, else the catalog's own when it needs
        nothing looked up first (a device sign-in's)."""
        if item.client:
            return item.client
        spec = item.sign_in or {}
        if spec.get("client") == "catalog" and not spec.get("discover") and spec.get("clientId"):
            return {"clientId": str(spec["clientId"])}
        return {}

    def token_url(self, item: Offered) -> str:
        client = self.client_of(item)
        url = client.get("tokenUrl") or fill_template(str((item.sign_in or {}).get("tokenUrl") or ""), {**item.details, **client})
        if not url or "{" in url:
            raise ValueError("no token endpoint known for this connector")
        return url

    def token_call(self, item: Offered, form: dict[str, str]) -> dict:
        client = self.client_of(item)
        if not client.get("clientId"):
            raise ValueError("the connector has no sign-in client")
        form = {**form, "client_id": client["clientId"]}
        #-- a registered client's own secret, or our confidential client's (the platform gives it with the card, to this
        #-- agent alone: it is never saved with the connector)
        secret = client.get("clientSecret") or (item.sign_in or {}).get("clientSecret")
        if secret:
            form["client_secret"] = str(secret)
        if (item.sign_in or {}).get("resource") and item.server_url:
            form["resource"] = item.server_url
        answer = self.http("POST", self.token_url(item), urllib.parse.urlencode(form).encode(),
                           {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"})
        found = answer.json()
        if not isinstance(found, dict):
            found = {key: values[0] for key, values in urllib.parse.parse_qs(answer.text).items()} if "=" in answer.text else {}
        if answer.status >= 400 or found.get("error") or not found.get("access_token"):
            code = str(found.get("error") or "")
            raise OAuthError(f"the token endpoint refused (HTTP {answer.status}{', ' + code if code else ''})", code)
        return found

    def pair_of(self, item: Offered, answer: dict) -> dict:
        now_ms = int(self.now() * 1000)
        expires_in = answer.get("expires_in")
        try:
            expires_at = now_ms + int(float(expires_in)) * 1000 if expires_in not in (None, "") else None
        except (TypeError, ValueError):
            expires_at = None
        return {"connectorId": item.id, "base": item.token_version, "access": str(answer["access_token"]),
                "refresh": str(answer["refresh_token"]) if answer.get("refresh_token") else None, "expiresAt": expires_at, "issuedAt": now_ms}

    def exchange(self, item: Offered, given: dict) -> None:
        if not given.get("code") or not given.get("verifier"):
            raise ValueError("the sign-in code or its verifier is missing")
        answer = self.token_call(item, {"grant_type": "authorization_code", "code": str(given["code"]), "redirect_uri": str(given.get("redirectUri") or ""),
                                        "code_verifier": str(given["verifier"])})
        missing = self.missing_scopes(item, answer)
        if missing:
            raise ValueError(f"the sign-in didn't allow everything the connector needs ({', '.join(missing)}): sign in again and leave every box ticked")
        #-- a new sign-in replaces whatever token there is: on a 409 it is saved over the platform's newer version
        pair = {**self.pair_of(item, answer), "signIn": True}
        self.keep_pending(pair)
        if not self.save(item, pair):
            #-- tried again at the next tick from the pending file; the console sees it signed in once saved
            self.log(f"connector keeper: {item.name}'s new sign-in is kept here until its save goes through")
        return None

    @staticmethod
    def missing_scopes(item: Offered, answer: dict) -> list[str]:
        """The scopes asked for that the token answer didn't grant, when the catalog checks them (Google lets the tenant
        owner untick some); an answer that names none grants what was asked."""
        spec = item.sign_in or {}
        granted = str(answer.get("scope") or "").split()
        if not spec.get("checkScopes") or not granted:
            return []
        return [scope for scope in spec.get("scopes") or [] if scope not in granted and scope not in ("openid", "email")]

    # -- TOKEN: a personal access token instead of a sign-in (docs/connector-sign-in-plan.md §14.2) ------------------------

    def take_token(self, item: Offered, given: dict) -> None:
        """The tenant owner's token, checked with the catalog's call on the token server, then saved as the connector's
        token with that server and the headers filled from the fields: no expiry, no refresh."""
        spec = (item.sign_in or {}).get("token")
        if not isinstance(spec, dict):
            raise ValueError("this connector doesn't take a personal access token")
        token, server = str(given.get("token") or "").strip(), str(given.get("server") or "").strip()
        values = {str(key): str(value) for key, value in (given.get("values") or {}).items()} if isinstance(given.get("values"), dict) else {}
        if not token or not re.fullmatch(r"https://[^\s{}]+", server):
            raise ValueError("the token or its server's https address is missing")
        headers = {str(key): fill_template(str(value), values) for key, value in (spec.get("headers") or {}).items()}
        if any("{" in value for value in headers.values()):
            raise ValueError("a field the token server needs is missing")
        check = spec.get("check") if isinstance(spec.get("check"), dict) else {}
        config = {"url": server, "transport": "http", "headers": {**headers, "Authorization": f"Bearer {token}"}}
        try:
            self.caller(config, str(check.get("tool") or ""), dict(check.get("args") or {}))
        except Exception as error:  # noqa: BLE001 - whatever the server said, in short (the token scrubbed by the caller)
            raise ValueError(f"{urllib.parse.urlsplit(server).netloc} didn't take the token: check it, the fields and the token server's address "
                             f"({type(error).__name__}: {str(error)[:160]})") from error
        #-- like an exchange: it replaces whatever token there is
        pair = {"connectorId": item.id, "base": item.token_version, "access": token, "refresh": None, "expiresAt": None,
                "issuedAt": int(self.now() * 1000), "server": server, "headers": headers, "signIn": True}
        self.keep_pending(pair)
        if not self.save(item, pair):
            self.log(f"connector keeper: {item.name}'s new token is kept here until its save goes through")
        return None

    # -- DEVICE: the device flow (RFC 8628) with the catalog's client ------------------------------------------------------

    def start_device(self, item: Offered) -> dict:
        """A code for the tenant owner to enter on the provider's page; the device code stays in this computer's files
        and is polled at each round until the tenant owner approves, refuses, or it expires."""
        spec = item.sign_in or {}
        client = self.client_of(item)
        url = fill_template(str(spec.get("deviceUrl") or ""), dict(item.details))
        if spec.get("flow") != "device" or not client.get("clientId") or not url.startswith("https://") or "{" in url:
            raise ValueError("this connector doesn't sign in with a code")
        form = {"client_id": client["clientId"]}
        if spec.get("scopes"):
            form["scope"] = " ".join(str(scope) for scope in spec["scopes"])
        answer = self.http("POST", url, urllib.parse.urlencode(form).encode(), {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"})
        found = answer.json()
        if answer.status >= 400 or not isinstance(found, dict) or not all(found.get(key) for key in ("device_code", "user_code", "verification_uri")):
            code = str(found.get("error") or "") if isinstance(found, dict) else ""
            raise OAuthError(f"the provider gave no sign-in code (HTTP {answer.status}{', ' + code if code else ''})", code)
        now = self.now()
        try:
            interval = max(int(found.get("interval") or 5), 1)
            expires_at = now + int(found.get("expires_in") or DEVICE_EXPIRES_S)
        except (TypeError, ValueError):
            interval, expires_at = 5, now + DEVICE_EXPIRES_S
        self._write(self.device_path(item.id), {"connectorId": item.id, "deviceCode": str(found["device_code"]), "interval": interval, "expiresAt": expires_at, "nextAt": now + interval})
        return {"userCode": str(found["user_code"]), "verificationUri": str(found["verification_uri"]), "expiresAt": int(expires_at * 1000)}

    def poll_device(self, connector_id: str, now: float) -> None:
        state = self._read(self.device_path(connector_id))
        if not isinstance(state, dict) or not state.get("deviceCode"):
            self.drop_device(connector_id)
            return
        item = self.item(connector_id)
        if item is None or now >= float(state.get("expiresAt") or 0):
            self.log(f"connector keeper: a sign-in code for {item.name if item else connector_id} expired without being used")
            self.drop_device(connector_id)
            return
        if now < float(state.get("nextAt") or 0):
            return
        interval = int(state.get("interval") or 5)
        try:
            answer = self.token_call(item, {"grant_type": DEVICE_GRANT, "device_code": str(state["deviceCode"])})
        except OAuthError as error:
            if error.code in ("authorization_pending", "slow_down"):
                interval += 5 if error.code == "slow_down" else 0
                self._write(self.device_path(connector_id), {**state, "interval": interval, "nextAt": now + interval})
                return
            self.log(f"connector keeper: {item.name}'s sign-in with a code ended ({error.code or error})")
            self.drop_device(connector_id)
            return
        except (OSError, ValueError) as error:
            self.log(f"connector keeper: {item.name}'s sign-in code not checked ({str(error)[:120]}); asked again shortly")
            self._write(self.device_path(connector_id), {**state, "nextAt": now + interval * 2})
            return
        self.drop_device(connector_id)
        #-- like an exchange: it replaces whatever token there is
        pair = {**self.pair_of(item, answer), "signIn": True}
        self.keep_pending(pair)
        self.log(f"connector keeper: {item.name} signed in with a code")
        if not self.save(item, pair):
            self.log(f"connector keeper: {item.name}'s new sign-in is kept here until its save goes through")

    def refresh(self, item: Offered) -> None:
        refresh = (item.refresh or {}).get("refreshToken")
        if not refresh:
            if item.has_refresh:
                #-- on the platform but not readable here yet (key sync widens it to this computer): later
                self.log(f"connector keeper: {item.name}'s refresh token isn't readable here yet")
                self.later(item)
                return
            self.needs_sign_in(item, "there is no refresh token")
            return
        try:
            answer = self.token_call(item, {"grant_type": "refresh_token", "refresh_token": str(refresh)})
        except OAuthError as error:
            if error.code == "invalid_grant":
                self.needs_sign_in(item, "the refresh token was refused")
            else:
                self.log(f"connector keeper: {item.name} not refreshed ({error}); tried again in a minute")
                self.later(item)
            return
        except (OSError, ValueError) as error:
            self.log(f"connector keeper: {item.name} not refreshed ({scrub(str(error), [refresh])[:200]}); tried again in a minute")
            self.later(item)
            return
        #-- the lifetime of the token it replaces, before the save reads the cards again
        before = (item.token_expires_at - item.token_issued_at) if item.token_expires_at and item.token_issued_at else None
        pair = self.pair_of(item, answer)
        self.keep_pending(pair)
        self.log(f"connector keeper: {item.name} refreshed" + (f", valid until {time.strftime('%H:%M UTC', time.gmtime(pair['expiresAt'] / 1000))}" if pair["expiresAt"] else ""))
        self.save(item, pair)
        self.watch_end(item, pair, before)

    def watch_end(self, item: Offered, pair: dict, before: int | None) -> None:
        """A refreshed token living much shorter than the one before (`before`, ms): the sign-in ends when it does. The
        tenant owner is told once, and it is refreshed again only just before then (not every minute as the lifetime
        shrinks)."""
        ends, issued = pair.get("expiresAt"), pair.get("issuedAt")
        if not before or not ends or not issued or ends - issued >= CAPPED_SHARE * before:
            return
        self.retry_at[item.id] = max(self.now() + RETRY_S, ends / 1000 - BEFORE_END_S)
        self.ctx.connectors.sign_ins[item.id] = {"state": "ending", "at": int(ends)}
        if abs(self.told_end.get(item.id, 0) - ends) < BEFORE_END_S * 1000:
            #-- the same end (to the minute: each refresh's own clock differs a little), told already
            return
        self.told_end[item.id] = int(ends)
        at = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(ends / 1000))
        self.log(f"connector keeper: {item.name}'s sign-in ends at {at}: the provider no longer extends it")
        self.alert(f"The sign-in of the connector {item.name} ({self.kind_name(item)}) ends at {at}: its provider no longer extends it, whatever you refresh "
                   "(a Google app in testing ends a sign-in after 7 days). Tell the tenant owner to sign in again on the connector's page in the "
                   f"console before then{self.users_text(item)}. You keep its sign-in and refresh it on your own; there is nothing else they need to do.")

    def kind_name(self, item: Offered) -> str:
        return item.kind.lower().replace("_", " ")

    def users_text(self, item: Offered) -> str:
        users = sorted({self.name_of(reader) for reader in item.readers if reader != (self.ctx.agent_id if self.ctx else "")})
        return f"; until then {', '.join(users)} can't use it" if users else ""

    def alert(self, situation: str) -> None:
        if not self.tell:
            return
        try:
            self.tell(situation)
        except Exception as error:  # noqa: BLE001 - telling is on top: the connector's state is already marked
            self.log(f"connector keeper: the tenant owner couldn't be told ({type(error).__name__}: {error})")

    def needs_sign_in(self, item: Offered, why: str) -> None:
        self.log(f"connector keeper: {item.name} needs the tenant owner to sign in again ({why})")
        try:
            self.ctx.platform.call("PUT", f"/agent-runtime/connectors/{item.id}/sign-in-state", {"state": NEEDS_SIGN_IN})
            item.sign_in_state = NEEDS_SIGN_IN
        except PlatformError as error:
            self.log(f"connector keeper: couldn't mark {item.name} as needing a sign-in ({error})")
            self.later(item)
            return
        now = self.now()
        self.ctx.connectors.sign_ins[item.id] = {"state": "lost", "at": int(now * 1000), "why": why}
        at = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(now))
        self.alert(f"The sign-in of the connector {item.name} ({self.kind_name(item)}) was lost at {at}: {why}, so you can't refresh it any more. "
                   f"Tell the tenant owner to sign in again on the connector's page in the console{self.users_text(item)}. You keep its sign-in "
                   "and refresh it on your own once they have.")

    # -- saving ------------------------------------------------------------------------------------------------------------

    def keep_pending(self, pair: dict) -> None:
        self._write(self.pending_path(pair["connectorId"]), pair)

    def drop_pending(self, connector_id: str) -> None:
        try:
            os.remove(self.pending_path(connector_id))
        except OSError:
            pass

    def save(self, item: Offered, pair: dict) -> bool:
        """The pair sealed and saved on the platform over the version it replaces: the access token for the tenant key,
        this agent and the readers; the refresh token for the tenant key and this agent only. True once saved."""
        ctx = self.ctx
        if not pair.get("access"):
            self.drop_pending(item.id)
            return False
        recipients = ctx.keys_of([reader for reader in item.readers if reader != ctx.agent_id])
        sealed_for = sorted({str(key.get("agentId")) for key in recipients})
        secret = {"credential": pair["access"], **({"expiresAt": pair["expiresAt"]} if pair.get("expiresAt") else {}),
                  **({"server": pair["server"], "headers": pair.get("headers") or {}} if pair.get("server") else {})}
        body: dict = {"version": int(pair.get("base") or 0), "secret": ctx.keys.seal_json(secret, connector_context(ctx.tenant_id, item.ref, "secret"), recipients)}
        if pair.get("refresh"):
            body["refresh"] = ctx.keys.seal_json({"refreshToken": pair["refresh"]}, connector_context(ctx.tenant_id, item.ref, "refresh"), [])
        if pair.get("expiresAt"):
            body["expiresAt"] = pair["expiresAt"]
        if pair.get("issuedAt"):
            body["issuedAt"] = pair["issuedAt"]
        if pair.get("signIn"):
            body["signedIn"] = True
        try:
            answer = ctx.platform.call("PUT", f"/agent-runtime/connectors/{item.id}/token", body) or {}
        except PlatformError as error:
            if error.status == 409:
                return self.lost_race(item, pair)
            self.log(f"connector keeper: {item.name}'s token not saved ({error}); saved again at the next tick, without refreshing")
            self.later(item)
            return False
        version = int(answer.get("version") or int(pair.get("base") or 0) + 1)
        item.token_version, item.shared, item.sign_in_state = version, pair["access"], SIGNED_IN
        item.token_server, item.token_headers = pair.get("server"), pair.get("headers") if pair.get("server") else None
        item.token_expires_at, item.token_issued_at = pair.get("expiresAt"), pair.get("issuedAt")
        if pair.get("refresh"):
            item.refresh, item.has_refresh = {"refreshToken": pair["refresh"]}, True
        self.remember_sealed(item.id, version, sealed_for)
        self.drop_pending(item.id)
        self.retry_at.pop(item.id, None)
        self.log(f"connector keeper: {item.name}'s token saved (version {version}, sealed for {len(sealed_for)} agent(s) besides itself)")
        #-- a new sign-in of one it uses itself: read again now, so its tools load and it shows connected (the platform's
        #-- signal goes to the other holders, not to the agent that saved it)
        if item.access in (READ, READ_WRITE) and item.tools is None:
            try:
                ctx.resync()
            except Exception as error:  # noqa: BLE001 - the next config or tick reads them again
                self.log(f"connector keeper: {item.name}: couldn't read the connectors again ({type(error).__name__})")
        return True

    def lost_race(self, item: Offered, pair: dict) -> bool:
        """409: another save replaced the version first. Read the cards again; the pair is dropped only if the platform's
        version is newer than the one it was refreshed from."""
        try:
            self.ctx.resync()
        except Exception as error:  # noqa: BLE001 - tried again at the next tick
            self.log(f"connector keeper: {item.name}: couldn't read the connectors again ({type(error).__name__})")
            self.later(item)
            return False
        current = self.item(item.id)
        base = int(pair.get("base") or 0)
        if current is not None and pair.get("signIn") and current.token_version > base:
            retried = {**pair, "base": current.token_version, "signIn": False}
            self.keep_pending(retried)
            self.log(f"connector keeper: {item.name}: the new sign-in is saved over version {current.token_version}")
            return self.save(current, retried)
        if current is None or current.token_version > base:
            self.log(f"connector keeper: {item.name}: another save won (version {current.token_version if current else '?'}); this pair is dropped")
            self.drop_pending(item.id)
            return False
        self.later(item)
        return False

    def reseal_if_needed(self, item: Offered) -> None:
        """The current access token sealed again (a new version, no refresh) when the agents allowed changed since it was
        sealed here, or when it wasn't sealed here (another computer, before a restart that lost the record)."""
        ctx = self.ctx
        recipients = ctx.keys_of([reader for reader in item.readers if reader != ctx.agent_id])
        wanted = sorted({str(key.get("agentId")) for key in recipients})
        known = self.sealed().get(item.id)
        if isinstance(known, dict) and known.get("version") == item.token_version and sorted(known.get("readers") or []) == wanted:
            return
        self.log(f"connector keeper: {item.name}'s token sealed again for its readers ({len(wanted)} agent(s))")
        self.save(item, {"connectorId": item.id, "base": item.token_version, "access": item.shared, "refresh": None,
                         "expiresAt": item.token_expires_at, "issuedAt": item.token_issued_at,
                         **({"server": item.token_server, "headers": item.token_headers or {}} if item.token_server else {})})

    # -- LIST: what a project can pick, through the connector's own MCP tool or the provider's API ---------------------------

    def list_picker(self, item: Offered, key: str) -> dict:
        picker = next((picker for picker in item.pickers if picker.get("key") == key), None)
        if picker is None or not isinstance(picker.get("listing"), dict):
            raise ValueError(f"the connector has no picker {key or '(none named)'}")
        if item.sign_in_state != SIGNED_IN or not item.shared or item.expired(self.now()):
            raise ValueError("the connector isn't signed in with a valid token")
        config = server_config_of(item)
        found: list[dict] = []
        for entry_id, name in self.list_items(config, item.shared, picker["listing"], dict(item.details)):
            if all(entry_id.lower() != known["id"].lower() for known in found):
                found.append({"id": entry_id, "name": name})
        return {"items": found}

    def list_answer(self, config: dict | None, token: str, spec: dict, values: dict[str, str], paging: dict[str, Any]) -> Any:
        """One page: the MCP tool's answer, or a GET of the API's URL with the token as a bearer token."""
        if spec.get("url"):
            url = str(fill_args(str(spec["url"]), values))
            if paging:
                url += ("&" if "?" in url else "?") + urllib.parse.urlencode(paging)
            answer = self.http("GET", url, None, {**{str(key): str(value) for key, value in (spec.get("headers") or {}).items()}, "authorization": f"Bearer {token}"})
            if answer.status != 200:
                raise ValueError(f"{urllib.parse.urlsplit(url).netloc} refused the listing (HTTP {answer.status})")
            return answer.json()
        if not config:
            raise ValueError("the connector has no MCP server")
        answer = first_json(self.caller(config, str(spec["tool"]), {**fill_args(spec.get("args") or {}, values), **paging}))
        #-- a server that wraps its answer ({"result": ...}, as FastMCP does for some return types): the answer is inside
        return answer["result"] if isinstance(answer, dict) and list(answer) == ["result"] else answer

    def list_items(self, config: dict | None, token: str, spec: dict, values: dict[str, str], depth: int = 0) -> list[tuple[str, str]]:
        if not (spec.get("tool") or spec.get("url")) or not spec.get("id"):
            raise ValueError("the picker's listing names no tool, URL or id")
        page = spec.get("page") if isinstance(spec.get("page"), dict) else None
        cursor = spec.get("cursor") if not page and isinstance(spec.get("cursor"), dict) else None
        number = int(page.get("start", 1)) if page else 0
        paged = page or cursor
        size = int(paged["size"]) if paged and paged.get("size") else None
        next_cursor: str | None = None
        out: list[tuple[str, str]] = []
        seen_pages: set[str] = set()
        for _ in range(MAX_PAGES if paged else 1):
            paging: dict[str, Any] = {}
            if page:
                paging[str(page["arg"])] = number
            if cursor and next_cursor:
                paging[str(cursor["arg"])] = next_cursor
            if paged and paged.get("sizeArg") and size:
                paging[str(paged["sizeArg"])] = size
            answer = self.list_answer(config, token, spec, values, paging)
            items = dig(answer, spec.get("items"))
            if not isinstance(items, list):
                raise ValueError(f"{spec.get('tool') or 'the API'}'s answer has no list" + (f" at {spec['items']}" if spec.get("items") else ""))
            fingerprint = json.dumps(items[:3], sort_keys=True, default=str)
            if items and fingerprint in seen_pages:
                break  # a server that ignores the page argument
            seen_pages.add(fingerprint)
            for raw in items:
                entry_id = dig(raw, str(spec["id"]))
                if entry_id is None or str(entry_id).strip() == "":
                    continue
                name = dig(raw, str(spec["name"])) if spec.get("name") else None
                entry_id, name = str(entry_id).strip(), str(name if name is not None else entry_id).strip()
                each = spec.get("each")
                if isinstance(each, dict) and depth < 3:
                    for child_id, child_name in self.list_items(config, token, each, {**values, "parent.id": entry_id, "parent.name": name}, depth + 1):
                        out.append((child_id, child_name) if each.get("own") else (f"{entry_id}/{child_id}", f"{name}/{child_name}"))
                else:
                    out.append((entry_id, name))
            if cursor:
                found = dig(answer, str(cursor["next"]))
                if dig(answer, str(cursor["more"])) is not True or found is None or not str(found).strip():
                    break
                next_cursor = str(found)
                continue
            if not page or not items or (size and len(items) < size):
                break
            number += 1
        return out
