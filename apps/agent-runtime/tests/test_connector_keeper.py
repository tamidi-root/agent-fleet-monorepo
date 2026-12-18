"""The secretary keeps the connectors' sign-ins (connector_keeper.py, docs/connector-sign-in-plan.md §2–§4): the client
registered, the code exchanged, the token refreshed and saved in the right order, sealed again for new readers, and a
project's pick listed through the connector's own MCP tool. HTTP, the platform and the key socket are fakes."""

import json
import os
import stat
import tempfile
import time
import unittest
import urllib.parse

from agent_runtime.connector_keeper import Keeper, Response, first_json, well_known
from agent_runtime.connectors import Connectors, server_config_of
from agent_runtime.platform import PlatformError

HOUR_MS = 3600 * 1000
SERVER = "https://mcp.example.com/v1/mcp"


class FakeKeys:
    """Seals as a readable record of what and for whom; opens what it sealed (the tests' "envelopes" are plaintext)."""

    def seal_json(self, value, context, recipients=None):
        return {"sealed": value, "context": context, "for": sorted(key["agentId"] for key in recipients or [])}

    def open_json(self, envelope, context, writers=None):  # noqa: ARG002
        return envelope["sealed"] if isinstance(envelope, dict) and "sealed" in envelope else envelope


class FakePlatform:
    def __init__(self, cards: list[dict], requests: list[dict] | None = None) -> None:
        self.cards = cards
        self.requests = requests or []
        self.calls: list[tuple] = []
        self.fail_token: list[int] = []  # statuses the next token saves answer with

    def call(self, method: str, path: str, body=None):
        self.calls.append((method, path, body))
        if path == "/agent-runtime/connectors":
            return {"connectors": self.cards}
        if path == "/agent-runtime/connector-requests":
            return {"requests": self.requests}
        if path.endswith("/token"):
            if self.fail_token:
                status = self.fail_token.pop(0)
                raise PlatformError(status, "CONFLICT" if status == 409 else "ERROR", "no")
            card = next(card for card in self.cards if path == f"/agent-runtime/connectors/{card['id']}/token")
            if body["version"] != card["tokenVersion"]:
                raise PlatformError(409, "CONFLICT", "stale")
            card.update(tokenVersion=card["tokenVersion"] + 1, secret=body["secret"], tokenExpiresAt=body.get("expiresAt"), tokenIssuedAt=body.get("issuedAt"),
                        **({"refresh": body["refresh"]} if body.get("refresh") else {}))
            return {"version": card["tokenVersion"]}
        return {"ok": True}

    def puts(self, suffix: str) -> list:
        return [body for method, path, body in self.calls if method == "PUT" and path.endswith(suffix)]


def keeper_card(**extra) -> dict:
    now = int(time.time() * 1000)
    return {"id": "c1", "ref": "ref1", "name": "Atlassian", "kind": "ATLASSIAN", "catalogId": "atlassian", "access": "NONE", "auth": "SHARED",
            "details": {"site": "https://acme.atlassian.net"}, "serverUrl": SERVER, "signInState": "SIGNED_IN", "tokenVersion": 4,
            "secret": {"sealed": {"credential": "at-old", "expiresAt": now + HOUR_MS}}, "tokenExpiresAt": now + HOUR_MS, "tokenIssuedAt": now,
            "keeper": True, "client": {"sealed": {"clientId": "cid", "tokenUrl": "https://auth.example.com/token"}}, "refresh": {"sealed": {"refreshToken": "rt-old"}},
            "readers": ["pm1", "eng1"], "signIn": {"scopes": [], "client": "dynamic", "resource": True}, "projects": [], **extra}


class KeeperBase(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.logs: list[str] = []
        self.http_calls: list[tuple] = []
        self.routes: dict[str, object] = {}
        self.clock = time.time()
        self.tool_calls: list[tuple] = []
        self.answers: dict = {}
        self.keeper = Keeper(self.dir.name, self.logs.append, http=self.http, caller=self.call_tool, now=lambda: self.clock)
        self.keys = FakeKeys()

    def http(self, method, url, body=None, headers=None, timeout=30, redirects=True):  # noqa: ARG002
        self.http_calls.append((method, url, body, headers or {}))
        route = self.routes.get(url)
        if callable(route):
            return route(body)
        return route or Response(404, {}, "")

    def call_tool(self, config, tool, arguments):
        self.tool_calls.append((config, tool, arguments))
        return self.answers[tool](arguments)

    def setup_platform(self, card: dict, requests: list[dict] | None = None) -> None:
        self.platform = FakePlatform([card], requests)
        self.connectors = Connectors(self.dir.name, lambda _: None, lister=lambda config: [])
        self.connectors.sync(self.platform, self.keys.open_json, "t1", "v1")

    def tend(self, requests_version: str | None = None) -> None:
        def resync():
            self.connectors.sync(self.platform, self.keys.open_json, "t1", "v-re", force=True)

        keys_of = lambda ids: [{"agentId": agent} for agent in ids if agent in ("pm1", "eng1", "pm2")]  # noqa: E731
        self.keeper.tend(self.platform, self.connectors, self.keys, "t1", "sec1", keys_of, resync, requests_version=requests_version)

    def token_endpoint(self, answer: dict, status: int = 200) -> None:
        self.routes["https://auth.example.com/token"] = lambda body: Response(status, {}, json.dumps(answer))

    def token_posts(self) -> list[dict]:
        return [{key: values[0] for key, values in urllib.parse.parse_qs(body.decode()).items()} for method, url, body, _ in self.http_calls if url.endswith("/token")]

    def logged(self) -> str:
        return "\n".join(self.logs)


class RequestsTest(KeeperBase):
    def test_register_discovers_the_server_and_registers_a_client(self) -> None:
        self.setup_platform(keeper_card(signInState="NOT_SIGNED_IN", secret=None, client=None, refresh=None, tokenExpiresAt=None),
                            [{"id": "q1", "requestRef": "rq1", "connectorId": "c1", "connectorRef": "ref1", "kind": "REGISTER",
                              "input": {"sealed": {"redirectUri": "https://console.example/connectors/callback"}}}])
        self.routes[SERVER] = Response(401, {"www-authenticate": 'Bearer realm="x", resource_metadata="https://mcp.example.com/meta/prm"'}, "")
        self.routes["https://mcp.example.com/meta/prm"] = Response(200, {}, json.dumps({"resource": SERVER, "authorization_servers": ["https://auth.example.com"]}))
        self.routes["https://auth.example.com/.well-known/oauth-authorization-server"] = Response(200, {}, json.dumps({
            "authorization_endpoint": "https://auth.example.com/authorize", "token_endpoint": "https://auth.example.com/token", "registration_endpoint": "https://auth.example.com/register"}))
        self.routes["https://auth.example.com/register"] = lambda body: Response(201, {}, json.dumps({"client_id": "dyn-1"}))
        self.tend("h1")
        registered = next(json.loads(body) for method, url, body, _ in self.http_calls if url.endswith("/register"))
        self.assertEqual(registered, {"client_name": "Agent Fleet", "redirect_uris": ["https://console.example/connectors/callback"],
                                      "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "token_endpoint_auth_method": "none"})
        (state,) = self.platform.puts("/sign-in-state")
        self.assertEqual(state["state"], "NOT_SIGNED_IN")
        self.assertEqual(state["client"], {"sealed": {"clientId": "dyn-1", "authorizeUrl": "https://auth.example.com/authorize", "tokenUrl": "https://auth.example.com/token",
                                                      "redirectUri": "https://console.example/connectors/callback"},
                                           "context": "t1/connector/ref1/client", "for": []})
        (done,) = self.platform.puts("/connector-requests/q1")
        self.assertEqual(done, {"status": "DONE", "output": {"sealed": {"clientId": "dyn-1", "authorizeUrl": "https://auth.example.com/authorize"},
                                                            "context": "t1/connector/ref1/request/rq1/output", "for": []}})

    def test_register_with_the_catalogs_client_reads_the_directory_first(self) -> None:
        sign_in = {"client": "catalog", "clientId": "our-app", "scopes": ["offline_access"],
                   "authorizeUrl": "https://login.example.com/{tenantId}/authorize", "tokenUrl": "https://login.example.com/{tenantId}/token",
                   "discover": {"url": "https://dev.example.com/{organization}/_apis/connectionData", "header": "x-vss-resourcetenant", "key": "tenantId"}}
        request = [{"id": "q1", "requestRef": "rq1", "connectorId": "c1", "connectorRef": "ref1", "kind": "REGISTER",
                    "input": {"sealed": {"redirectUri": "https://console.example/connectors/callback"}}}]
        self.setup_platform(keeper_card(signInState="NOT_SIGNED_IN", secret=None, client=None, refresh=None, tokenExpiresAt=None, serverUrl=None,
                                        details={"organization": "acme"}, signIn=sign_in), request)
        self.routes["https://dev.example.com/acme/_apis/connectionData"] = Response(302, {"x-vss-resourcetenant": "dir-1"}, "")
        self.tend("h1")
        (state,) = self.platform.puts("/sign-in-state")
        self.assertEqual(state["client"]["sealed"], {"clientId": "our-app", "authorizeUrl": "https://login.example.com/dir-1/authorize", "tokenUrl": "https://login.example.com/dir-1/token"})
        (done,) = self.platform.puts("/connector-requests/q1")
        self.assertEqual(done["output"]["sealed"], {"clientId": "our-app", "authorizeUrl": "https://login.example.com/dir-1/authorize"})
        self.assertFalse(any(url.endswith("/register") for _, url, _, _ in self.http_calls))

    def test_register_with_the_catalogs_client_fails_for_an_unknown_organization(self) -> None:
        sign_in = {"client": "catalog", "clientId": "our-app", "scopes": [], "authorizeUrl": "https://login.example.com/{tenantId}/authorize",
                   "tokenUrl": "https://login.example.com/{tenantId}/token",
                   "discover": {"url": "https://dev.example.com/{organization}/_apis/connectionData", "header": "x-vss-resourcetenant", "key": "tenantId"}}
        self.setup_platform(keeper_card(signInState="NOT_SIGNED_IN", secret=None, client=None, refresh=None, tokenExpiresAt=None, serverUrl=None,
                                        details={"organization": "nope"}, signIn=sign_in),
                            [{"id": "q1", "requestRef": "rq1", "connectorId": "c1", "connectorRef": "ref1", "kind": "REGISTER", "input": {"sealed": {"redirectUri": "https://c/cb"}}}])
        self.tend("h1")
        (done,) = self.platform.puts("/connector-requests/q1")
        self.assertEqual(done["status"], "FAILED")
        self.assertIn("check the organization's name", done["error"])
        self.assertEqual(self.platform.puts("/sign-in-state"), [])

    def test_discovery_falls_back_to_the_well_known_paths(self) -> None:
        self.assertEqual(well_known(SERVER, "oauth-protected-resource"),
                         ["https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp", "https://mcp.example.com/.well-known/oauth-protected-resource"])
        self.routes["https://mcp.example.com/.well-known/oauth-protected-resource"] = Response(200, {}, json.dumps({"authorization_servers": ["https://auth.example.com/tenant"]}))
        self.routes["https://auth.example.com/.well-known/openid-configuration/tenant"] = Response(200, {}, json.dumps({
            "authorization_endpoint": "https://auth.example.com/a", "token_endpoint": "https://auth.example.com/t"}))
        self.assertEqual(self.keeper.discover(SERVER)["token_endpoint"], "https://auth.example.com/t")

    def test_discovery_says_when_the_address_is_a_web_page(self) -> None:
        #-- the Plane web address typed instead of its MCP server's: every path answers with the web app's page
        self.routes[SERVER] = Response(200, {"content-type": "text/html; charset=utf-8"}, "<!DOCTYPE html><html></html>")
        with self.assertRaisesRegex(ValueError, "answers with a web page: it isn't an MCP server"):
            self.keeper.discover(SERVER)

    def test_exchange_saves_the_tokens_sealed_for_the_readers(self) -> None:
        self.setup_platform(keeper_card(signInState="WAITING", secret=None, refresh=None, client={"sealed": {"clientId": "cid", "clientSecret": "csecret", "tokenUrl": "https://auth.example.com/token"}}),
                            [{"id": "q2", "requestRef": "rq2", "connectorId": "c1", "connectorRef": "ref1", "kind": "EXCHANGE",
                              "input": {"sealed": {"code": "the-code", "verifier": "the-verifier", "redirectUri": "https://console.example/cb"}}}])
        self.token_endpoint({"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3600, "token_type": "Bearer"})
        self.tend("h1")
        (form,) = self.token_posts()
        self.assertEqual(form, {"grant_type": "authorization_code", "code": "the-code", "redirect_uri": "https://console.example/cb", "code_verifier": "the-verifier",
                                "client_id": "cid", "client_secret": "csecret", "resource": SERVER})
        headers = next(headers for method, url, body, headers in self.http_calls if url.endswith("/token"))
        self.assertEqual(headers["accept"], "application/json")
        (saved,) = self.platform.puts("/token")
        self.assertEqual(saved["version"], 4)
        self.assertEqual(saved["secret"], {"sealed": {"credential": "at-1", "expiresAt": saved["expiresAt"]}, "context": "t1/connector/ref1/secret", "for": ["eng1", "pm1"]})
        self.assertEqual(saved["refresh"], {"sealed": {"refreshToken": "rt-1"}, "context": "t1/connector/ref1/refresh", "for": []})
        self.assertEqual(saved["expiresAt"] - saved["issuedAt"], HOUR_MS)
        self.assertEqual(self.platform.puts("/connector-requests/q2"), [{"status": "DONE"}])
        self.assertFalse(self.keeper.has_pending())
        self.assertNotIn("at-1", self.logged() + json.dumps(self.platform.puts("/connector-requests/q2")))

    def test_a_personal_access_token_is_checked_then_saved_with_its_server_and_headers(self) -> None:
        token_spec = {"fields": [{"key": "workspace"}], "headers": {"x-workspace-slug": "{workspace}"}, "check": {"tool": "project", "args": {"action": "list", "per_page": 1}}}
        card = keeper_card(details={"server": "https://mcp.example.com/http/mcp"}, serverUrl="{server}", signInState="NOT_SIGNED_IN", secret=None, refresh=None, tokenExpiresAt=None,
                           signIn={"scopes": [], "client": "dynamic", "token": token_spec})
        self.setup_platform(card, [{"id": "q6", "requestRef": "rq6", "connectorId": "c1", "connectorRef": "ref1", "kind": "TOKEN",
                                    "input": {"sealed": {"token": "pat-123", "server": "https://mcp.example.com/http/api-key/mcp", "values": {"workspace": "acme"}}}}])
        self.answers["project"] = lambda arguments: json.dumps({"results": []})
        self.tend("h1")
        ((config, tool, arguments),) = self.tool_calls
        self.assertEqual((tool, arguments), ("project", {"action": "list", "per_page": 1}))
        self.assertEqual(config, {"url": "https://mcp.example.com/http/api-key/mcp", "transport": "http", "headers": {"x-workspace-slug": "acme", "Authorization": "Bearer pat-123"}})
        (saved,) = self.platform.puts("/token")
        self.assertEqual(saved["secret"]["sealed"], {"credential": "pat-123", "server": "https://mcp.example.com/http/api-key/mcp", "headers": {"x-workspace-slug": "acme"}})
        self.assertEqual(saved["secret"]["for"], ["eng1", "pm1"])
        self.assertNotIn("expiresAt", saved)
        self.assertNotIn("refresh", saved)
        self.assertEqual(self.platform.puts("/connector-requests/q6"), [{"status": "DONE"}])
        self.assertNotIn("pat-123", self.logged())
        #-- the agents read it back with its server and headers, and connect there
        self.connectors.sync(self.platform, self.keys.open_json, "t1", "v2", force=True)
        item = self.connectors.offered[0]
        self.assertEqual(server_config_of(item), config)
        #-- sealed again for new readers, it keeps its server and headers
        self.keeper.reseal_if_needed(item)
        self.assertEqual(self.platform.puts("/token")[-1]["secret"]["sealed"]["server"], "https://mcp.example.com/http/api-key/mcp")

    def test_a_token_the_server_refuses_fails_the_request_without_showing_it(self) -> None:
        card = keeper_card(signInState="NOT_SIGNED_IN", secret=None, refresh=None, tokenExpiresAt=None,
                           signIn={"scopes": [], "client": "dynamic", "token": {"fields": [], "headers": {}, "check": {"tool": "project", "args": {}}}})
        self.setup_platform(card, [{"id": "q7", "requestRef": "rq7", "connectorId": "c1", "connectorRef": "ref1", "kind": "TOKEN",
                                    "input": {"sealed": {"token": "pat-bad", "server": "https://mcp.example.com/http/api-key/mcp", "values": {}}}}])
        def refuse(arguments: dict) -> str:
            raise RuntimeError("401 Unauthorized for Bearer pat-bad")
        self.answers["project"] = refuse
        self.tend("h1")
        (failed,) = self.platform.puts("/connector-requests/q7")
        self.assertEqual(failed["status"], "FAILED")
        self.assertIn("mcp.example.com didn't take the token", failed["error"])
        self.assertNotIn("pat-bad", failed["error"] + self.logged())
        self.assertEqual(self.platform.puts("/token"), [])

    def test_a_failure_answers_without_a_token(self) -> None:
        self.setup_platform(keeper_card(), [{"id": "q3", "requestRef": "rq3", "connectorId": "c1", "connectorRef": "ref1", "kind": "EXCHANGE",
                                             "input": {"sealed": {"code": "the-code", "verifier": "v", "redirectUri": "r"}}}])
        self.routes["https://auth.example.com/token"] = lambda body: Response(400, {}, json.dumps({"error": "invalid_grant", "error_description": "code the-code expired"}))
        self.tend("h1")
        (failed,) = self.platform.puts("/connector-requests/q3")
        self.assertEqual(failed["status"], "FAILED")
        self.assertIn("invalid_grant", failed["error"])
        self.assertNotIn("the-code", failed["error"])

    def test_requests_are_read_when_their_version_changes_or_every_few_minutes(self) -> None:
        self.setup_platform(keeper_card())
        self.tend("h1")
        self.tend("h1")
        reads = lambda: len([call for call in self.platform.calls if call[1] == "/agent-runtime/connector-requests"])  # noqa: E731
        self.assertEqual(reads(), 1)
        self.tend("h2")
        self.assertEqual(reads(), 2)
        self.clock += 301
        self.tend("h2")
        self.assertEqual(reads(), 3)

    def test_a_finished_request_409_is_left_as_it_is(self) -> None:
        self.setup_platform(keeper_card())
        self.tend(None)
        original = self.platform.call

        def call(method, path, body=None):
            if path.startswith("/agent-runtime/connector-requests/"):
                raise PlatformError(409, "CONFLICT", "finished")
            return original(method, path, body)

        self.platform.call = call
        self.keeper.finish({"id": "q9"}, {"status": "DONE"})
        self.assertIn("already finished", self.logged())

    def test_list_pages_and_lists_each_items_children(self) -> None:
        card = keeper_card(details={"organization": "acme"}, pickers=[{"key": "repositories", "git": True, "scopeArgs": {}, "listing": {
            "tool": "core_list_projects", "args": {"org": "{organization}"}, "items": "value", "id": "name", "name": "name", "page": {"arg": "page", "start": 1, "sizeArg": "top", "size": 2},
            "each": {"tool": "repo_list", "args": {"project": "{parent.name}", "pid": "{parent.id}"}, "id": "name"}}}],
            serverUrl=None, local={"package": "@azure-devops/mcp", "version": "2.11.1", "args": ["{organization}", "--authentication", "envvar"], "tokenEnv": "ADO_MCP_AUTH_TOKEN"})
        self.setup_platform(card, [{"id": "q4", "requestRef": "rq4", "connectorId": "c1", "connectorRef": "ref1", "kind": "LIST", "pickerKey": "repositories"}])
        pages = {1: [{"name": "Fin"}, {"name": "Shop"}], 2: [{"name": "Ops"}]}
        self.answers["core_list_projects"] = lambda arguments: "Here are the projects:\n" + json.dumps({"value": pages.get(arguments["page"], [])}) + "\n(end)"
        #-- Ops has no repositories; "API" is "api" again (deduplicated without case)
        self.answers["repo_list"] = lambda arguments: "[]" if arguments["project"] == "Ops" else json.dumps([{"name": "billing"}, {"name": "api"}, {"name": "API"}])
        self.tend("h1")
        config = self.tool_calls[0][0]
        self.assertEqual((config["command"], config["args"]), ("npx", ["-y", "@azure-devops/mcp@2.11.1", "acme", "--authentication", "envvar"]))
        self.assertEqual(config["env"]["ADO_MCP_AUTH_TOKEN"], "at-old")
        self.assertEqual([arguments for _, tool, arguments in self.tool_calls if tool == "core_list_projects"],
                         [{"org": "acme", "page": 1, "top": 2}, {"org": "acme", "page": 2, "top": 2}])
        self.assertIn({"project": "Fin", "pid": "Fin"}, [arguments for _, tool, arguments in self.tool_calls if tool == "repo_list"])
        (done,) = self.platform.puts("/connector-requests/q4")
        self.assertEqual(done["output"]["context"], "t1/connector/ref1/request/rq4/output")
        self.assertEqual(done["output"]["sealed"], {"items": [{"id": "Fin/billing", "name": "Fin/billing"}, {"id": "Fin/api", "name": "Fin/api"},
                                                              {"id": "Shop/billing", "name": "Shop/billing"}, {"id": "Shop/api", "name": "Shop/api"}]})

    def test_list_follows_a_cursor_while_the_answer_says_there_is_more(self) -> None:
        card = keeper_card(details={"server": "https://mcp.plane.so/http/mcp"}, serverUrl="{server}", pickers=[{"key": "planeProjects", "scopeArgs": {}, "listing": {
            "tool": "project", "args": {"action": "list"}, "items": "results", "id": "id", "name": "name",
            "cursor": {"arg": "cursor", "next": "next_cursor", "more": "next_page_results", "sizeArg": "per_page", "size": 2}}}])
        self.setup_platform(card, [{"id": "q5", "requestRef": "rq5", "connectorId": "c1", "connectorRef": "ref1", "kind": "LIST", "pickerKey": "planeProjects"}])
        pages = {None: ([{"id": "p1", "name": "Web"}, {"id": "p2", "name": "API"}], "2:1:0", True), "2:1:0": ([{"id": "p3", "name": "Ops"}], "2:2:0", False)}
        def answer(arguments: dict) -> str:
            items, cursor, more = pages[arguments.get("cursor")]
            #-- the second page wrapped as FastMCP wraps some answers
            page = {"results": items, "next_cursor": cursor, "next_page_results": more}
            return json.dumps({"result": page} if arguments.get("cursor") else page)
        self.answers["project"] = answer
        self.tend("h1")
        self.assertEqual(self.tool_calls[0][0]["url"], "https://mcp.plane.so/http/mcp")
        self.assertEqual([arguments for _, tool, arguments in self.tool_calls if tool == "project"],
                         [{"action": "list", "per_page": 2}, {"action": "list", "cursor": "2:1:0", "per_page": 2}])
        (done,) = self.platform.puts("/connector-requests/q5")
        self.assertEqual(done["output"]["sealed"], {"items": [{"id": "p1", "name": "Web"}, {"id": "p2", "name": "API"}, {"id": "p3", "name": "Ops"}]})

    def test_list_through_the_api_keeps_the_childrens_own_ids(self) -> None:
        installations = {"url": "https://api.example.com/user/installations", "headers": {"accept": "application/json"}, "items": "installations", "id": "id",
                         "name": "account.login", "page": {"arg": "page", "start": 1, "sizeArg": "per_page", "size": 2},
                         "each": {"url": "https://api.example.com/user/installations/{parent.id}/repositories", "items": "repositories", "id": "full_name", "own": True,
                                  "page": {"arg": "page", "start": 1, "sizeArg": "per_page", "size": 2}}}
        self.setup_platform(keeper_card(details={}, pickers=[{"key": "repositories", "git": True, "scopeArgs": {}, "listing": installations}]),
                            [{"id": "q5", "requestRef": "rq5", "connectorId": "c1", "connectorRef": "ref1", "kind": "LIST", "pickerKey": "repositories"}])
        self.routes["https://api.example.com/user/installations?page=1&per_page=2"] = Response(200, {}, json.dumps({"installations": [{"id": 7, "account": {"login": "acme"}}]}))
        self.routes["https://api.example.com/user/installations/7/repositories?page=1&per_page=2"] = Response(200, {}, json.dumps({"repositories": [{"full_name": "acme/api"}, {"full_name": "acme/web"}]}))
        self.routes["https://api.example.com/user/installations/7/repositories?page=2&per_page=2"] = Response(200, {}, json.dumps({"repositories": [{"full_name": "acme/ops"}]}))
        self.tend("h1")
        self.assertEqual(self.tool_calls, [])
        first = next(headers for _, url, _, headers in self.http_calls if url.endswith("/installations?page=1&per_page=2"))
        self.assertEqual(first, {"accept": "application/json", "authorization": "Bearer at-old"})
        (done,) = self.platform.puts("/connector-requests/q5")
        self.assertEqual(done["output"]["sealed"], {"items": [{"id": "acme/api", "name": "acme/api"}, {"id": "acme/web", "name": "acme/web"}, {"id": "acme/ops", "name": "acme/ops"}]})

    def test_first_json_is_lenient(self) -> None:
        self.assertEqual(first_json('[{"a": 1}]'), [{"a": 1}])
        self.assertEqual(first_json('Found 2: {"items": [1, 2]} done'), {"items": [1, 2]})
        with self.assertRaises(ValueError):
            first_json("nothing here")


DEVICE_SIGN_IN = {"scopes": [], "client": "catalog", "clientId": "our-app", "flow": "device", "deviceUrl": "https://gh.example/login/device/code",
                  "tokenUrl": "https://auth.example.com/token"}


class DeviceTest(KeeperBase):
    """The device flow (RFC 8628) with the catalog's client: a code at once, then polling at the provider's pace."""

    def start(self, **card) -> None:
        self.setup_platform(keeper_card(signInState="NOT_SIGNED_IN", secret=None, client=None, refresh=None, tokenExpiresAt=None, signIn=DEVICE_SIGN_IN, **card),
                            [{"id": "q1", "requestRef": "rq1", "connectorId": "c1", "connectorRef": "ref1", "kind": "DEVICE"}])
        self.routes["https://gh.example/login/device/code"] = lambda body: Response(200, {}, json.dumps({
            "device_code": "dc-secret", "user_code": "ABCD-1234", "verification_uri": "https://gh.example/login/device", "expires_in": 900, "interval": 5}))
        #-- a new requests version each time, so the keeper reads them
        self.tend(f"h{self.clock}")
        self.platform.requests = []

    def test_the_code_is_answered_at_once_and_the_device_code_stays_here(self) -> None:
        self.start()
        (asked,) = [urllib.parse.parse_qs(body.decode()) for method, url, body, _ in self.http_calls if url.endswith("/device/code")]
        self.assertEqual(asked, {"client_id": ["our-app"]})
        (done,) = self.platform.puts("/connector-requests/q1")
        self.assertEqual(done["output"]["sealed"], {"userCode": "ABCD-1234", "verificationUri": "https://gh.example/login/device", "expiresAt": int((self.clock + 900) * 1000)})
        self.assertNotIn("dc-secret", json.dumps(self.platform.calls))
        #-- nothing asked of the token endpoint before the interval
        self.assertEqual(self.token_posts(), [])

    def test_polled_until_approved_then_saved_like_a_sign_in(self) -> None:
        self.start()
        answers = [{"error": "authorization_pending"}, {"error": "slow_down"}, {"access_token": "at-new", "refresh_token": "rt-new", "expires_in": 28800}]
        self.routes["https://auth.example.com/token"] = lambda body: Response(200, {}, json.dumps(answers.pop(0)))
        for step in (5, 5, 10):
            self.clock += step
            self.tend()
        posts = self.token_posts()
        self.assertEqual(len(posts), 3)
        self.assertEqual(posts[0], {"grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": "dc-secret", "client_id": "our-app"})
        (saved,) = self.platform.puts("/token")
        self.assertEqual((saved["version"], saved["secret"]["sealed"]["credential"], saved["refresh"]["sealed"]), (4, "at-new", {"refreshToken": "rt-new"}))
        self.assertIn("signed in with a code", self.logged())
        self.clock += 60
        self.tend()
        self.assertEqual(len(self.token_posts()), 3)

    def test_a_new_sign_in_it_uses_itself_is_read_again_at_once(self) -> None:
        for access, again in (("READ", True), ("NONE", False)):
            with self.subTest(access=access):
                self.http_calls.clear()
                self.start(access=access)
                self.token_endpoint({"access_token": "at-new", "refresh_token": "rt-new", "expires_in": 3600})
                self.clock += 5
                self.tend()
                calls = [(method, path) for method, path, _ in self.platform.calls]
                saved = calls.index(("PUT", "/agent-runtime/connectors/c1/token"))
                self.assertEqual(("GET", "/agent-runtime/connectors") in calls[saved:], again)

    def test_slow_down_waits_longer(self) -> None:
        self.start()
        self.routes["https://auth.example.com/token"] = lambda body: Response(200, {}, json.dumps({"error": "slow_down"}))
        self.clock += 5
        self.tend()
        self.clock += 9
        self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        self.clock += 1
        self.tend()
        self.assertEqual(len(self.token_posts()), 2)

    def test_a_refusal_or_an_expired_code_ends_it(self) -> None:
        self.start()
        self.routes["https://auth.example.com/token"] = lambda body: Response(200, {}, json.dumps({"error": "access_denied"}))
        self.clock += 5
        self.tend()
        self.clock += 60
        self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        self.assertIn("ended (access_denied)", self.logged())
        self.assertEqual(self.platform.puts("/token"), [])
        #-- never approved: dropped once expired, without asking again
        self.http_calls.clear()
        self.start()
        self.clock += 901
        self.tend()
        self.assertEqual(self.token_posts(), [])
        self.assertIn("expired without being used", self.logged())

    def test_refreshed_with_the_catalogs_client_without_a_secret(self) -> None:
        now = int(self.clock * 1000)
        self.setup_platform(keeper_card(client=None, signIn=DEVICE_SIGN_IN, tokenIssuedAt=now - 7 * HOUR_MS, tokenExpiresAt=now + HOUR_MS))
        self.token_endpoint({"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 28800})
        self.tend()
        (post,) = self.token_posts()
        self.assertEqual(post, {"grant_type": "refresh_token", "refresh_token": "rt-old", "client_id": "our-app"})

    def test_only_a_device_sign_in_connector_starts_one(self) -> None:
        self.setup_platform(keeper_card(), [{"id": "q1", "requestRef": "rq1", "connectorId": "c1", "connectorRef": "ref1", "kind": "DEVICE"}])
        self.tend("h1")
        (done,) = self.platform.puts("/connector-requests/q1")
        self.assertEqual((done["status"], done["error"]), ("FAILED", "this connector doesn't sign in with a code"))


class RefreshTest(KeeperBase):
    def card_issued(self, lifetime_ms: int = HOUR_MS, **extra) -> dict:
        now = int(self.clock * 1000)
        return keeper_card(tokenIssuedAt=now, tokenExpiresAt=now + lifetime_ms, **extra)

    def test_refreshed_at_three_quarters_of_its_lifetime(self) -> None:
        self.setup_platform(self.card_issued())
        self.token_endpoint({"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 3600})
        self.keeper.remember_sealed("c1", 4, ["eng1", "pm1"])
        self.clock += 44 * 60
        self.tend()
        self.assertEqual(self.token_posts(), [])
        self.clock += 2 * 60
        self.tend()
        (form,) = self.token_posts()
        self.assertEqual(form, {"grant_type": "refresh_token", "refresh_token": "rt-old", "client_id": "cid", "resource": SERVER})
        (saved,) = self.platform.puts("/token")
        self.assertEqual((saved["version"], saved["refresh"]["sealed"], saved["secret"]["for"]), (4, {"refreshToken": "rt-2"}, ["eng1", "pm1"]))
        self.assertEqual(self.connectors.offered[0].token_version, 5)
        #-- not again before the new token's own three quarters
        self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        self.assertFalse(any("at-2" in line or "rt-2" in line for line in self.logs))

    def test_a_failed_save_is_retried_from_the_pending_file_without_refreshing_again(self) -> None:
        self.setup_platform(self.card_issued())
        self.token_endpoint({"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 3600})
        self.platform.fail_token = [503, 503]
        self.clock += 50 * 60
        self.tend()
        pending = self.keeper.pending_path("c1")
        self.assertTrue(os.path.exists(pending))
        self.assertEqual(stat.S_IMODE(os.stat(pending).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(pending)).st_mode), 0o700)
        with open(pending, encoding="utf-8") as handle:
            self.assertEqual((json.load(handle)["refresh"]), "rt-2")
        #-- the next tick before the retry time does nothing; after it, the same tokens are saved again, no refresh
        self.tend()
        self.clock += 61
        self.tend()
        self.clock += 61
        #-- a new keeper (the runtime restarted) finds the pending pair
        self.keeper = Keeper(self.dir.name, self.logs.append, http=self.http, caller=self.call_tool, now=lambda: self.clock)
        self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        saves = self.platform.puts("/token")
        self.assertEqual(len(saves), 3)
        self.assertTrue(all(save["refresh"]["sealed"] == {"refreshToken": "rt-2"} and save["secret"]["sealed"]["credential"] == "at-2" for save in saves))
        self.assertFalse(os.path.exists(pending))
        self.assertEqual(self.platform.cards[0]["tokenVersion"], 5)

    def test_a_409_drops_the_pair_only_when_the_platform_is_newer(self) -> None:
        self.setup_platform(self.card_issued())
        self.token_endpoint({"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 3600})
        #-- another save won meanwhile: the platform's version moved on
        self.platform.fail_token = [409]
        self.platform.cards[0]["tokenVersion"] = 6
        self.clock += 50 * 60
        self.tend()
        self.assertFalse(self.keeper.has_pending())
        self.assertIn("another save won", self.logged())
        #-- a 409 whose version didn't move: kept, saved later
        self.setup_platform(self.card_issued())
        self.platform.fail_token = [409]
        self.keeper.retry_at.clear()
        self.clock += 50 * 60
        self.tend()
        self.assertTrue(self.keeper.has_pending())

    def test_invalid_grant_or_no_refresh_token_needs_a_sign_in(self) -> None:
        self.setup_platform(self.card_issued())
        self.routes["https://auth.example.com/token"] = lambda body: Response(400, {}, json.dumps({"error": "invalid_grant"}))
        self.clock += 50 * 60
        self.tend()
        self.assertEqual(self.platform.puts("/sign-in-state"), [{"state": "NEEDS_SIGN_IN"}])
        self.assertEqual(self.platform.puts("/token"), [])
        #-- no refresh token at all
        self.setup_platform(self.card_issued(refresh=None))
        self.clock += 50 * 60
        self.tend()
        self.assertEqual(len(self.platform.puts("/sign-in-state")), 1)
        #-- only the first case's refresh was tried
        self.assertEqual(len(self.token_posts()), 1)

    def test_another_error_is_tried_again_later(self) -> None:
        self.setup_platform(self.card_issued())
        self.routes["https://auth.example.com/token"] = lambda body: Response(500, {}, "oops")
        self.clock += 50 * 60
        self.tend()
        self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        self.assertEqual(self.platform.puts("/sign-in-state"), [])

    def test_a_token_that_never_expires_is_never_refreshed(self) -> None:
        self.setup_platform(keeper_card(tokenExpiresAt=None, tokenIssuedAt=None, secret={"sealed": {"credential": "gho_x"}}))
        self.keeper.remember_sealed("c1", 4, ["eng1", "pm1"])
        self.clock += 10 * 24 * 3600
        self.tend()
        self.assertEqual(self.token_posts(), [])
        self.assertEqual(self.platform.puts("/token"), [])

    def test_sealed_again_for_new_readers_without_refreshing(self) -> None:
        self.setup_platform(self.card_issued())
        self.keeper.remember_sealed("c1", 4, ["eng1", "pm1"])
        self.tend()
        self.assertEqual(self.platform.puts("/token"), [])
        self.platform.cards[0]["readers"] = ["eng1", "pm1", "pm2"]
        self.connectors.sync(self.platform, self.keys.open_json, "t1", "v2")
        self.tend()
        (saved,) = self.platform.puts("/token")
        self.assertEqual((saved["version"], saved["secret"]["for"], saved["secret"]["sealed"]["credential"]), (4, ["eng1", "pm1", "pm2"], "at-old"))
        self.assertNotIn("refresh", saved)
        self.assertIn("issuedAt", saved)
        self.assertEqual(self.token_posts(), [])
        self.tend()
        self.assertEqual(len(self.platform.puts("/token")), 1)


if __name__ == "__main__":
    unittest.main()


#-- our own confidential client (Google Chat read): the platform gives its secret with the keeper's card only
GOOGLE_SIGN_IN = {"scopes": ["openid", "email", "chat.read"], "client": "catalog", "clientId": "our-web-app", "authorizeUrl": "https://auth.example.com/authorize",
                  "tokenUrl": "https://auth.example.com/token", "clientSecret": "our-secret", "checkScopes": True}


class ConfidentialClientTest(KeeperBase):
    def exchange(self, answer: dict) -> None:
        self.setup_platform(keeper_card(signInState="WAITING", secret=None, refresh=None, serverUrl=None, client={"sealed": {"clientId": "our-web-app", "tokenUrl": "https://auth.example.com/token"}},
                                        signIn=GOOGLE_SIGN_IN),
                            [{"id": "q9", "requestRef": "rq9", "connectorId": "c1", "connectorRef": "ref1", "kind": "EXCHANGE",
                              "input": {"sealed": {"code": "the-code", "verifier": "v", "redirectUri": "https://console.example/cb"}}}])
        self.token_endpoint(answer)
        self.tend("h1")

    def test_the_exchange_sends_the_cards_secret_and_marks_a_new_sign_in(self) -> None:
        self.exchange({"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3599, "scope": "openid https://www.googleapis.com/auth/userinfo.email chat.read"})
        (form,) = self.token_posts()
        self.assertEqual(form["client_secret"], "our-secret")
        (saved,) = self.platform.puts("/token")
        self.assertTrue(saved["signedIn"])
        #-- never saved with the connector's client
        self.assertNotIn("our-secret", json.dumps(self.platform.puts("/sign-in-state")) + json.dumps(saved) + self.logged())

    def test_a_sign_in_that_left_a_scope_unticked_fails(self) -> None:
        self.exchange({"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3599, "scope": "openid email"})
        self.assertEqual(self.platform.puts("/token"), [])
        (failed,) = self.platform.puts("/connector-requests/q9")
        self.assertEqual(failed["status"], "FAILED")
        self.assertIn("chat.read", failed["error"])

    def test_a_refresh_sends_the_cards_secret_and_isnt_a_new_sign_in(self) -> None:
        now = int(self.clock * 1000)
        self.setup_platform(keeper_card(client=None, serverUrl=None, signIn=GOOGLE_SIGN_IN, tokenIssuedAt=now - 7 * HOUR_MS, tokenExpiresAt=now + HOUR_MS))
        self.token_endpoint({"access_token": "at-2", "expires_in": 3599, "scope": "chat.read"})
        self.tend()
        (post,) = self.token_posts()
        self.assertEqual(post, {"grant_type": "refresh_token", "refresh_token": "rt-old", "client_id": "our-web-app", "client_secret": "our-secret"})
        (saved,) = self.platform.puts("/token")
        self.assertNotIn("signedIn", saved)


class SignInEndsTest(KeeperBase):
    """Lisa refreshed Google Chat all night; from 23:50 Google gave tokens that all ended at 00:12, then refused the refresh
    at 00:13. Nobody was told: the tenant owner learned it the next morning from a stuck agent, and Lisa, asked, answered
    from the platform's list (her own access: NONE) that she couldn't refresh it."""

    def setUp(self) -> None:
        super().setUp()
        self.told: list[str] = []
        self.keeper = Keeper(self.dir.name, self.logs.append, http=self.http, caller=self.call_tool, now=lambda: self.clock,
                             tell=self.told.append, name_of={"pm1": "Mina", "eng1": "Khoa"}.get)

    def card_issued(self, lifetime_ms: int = HOUR_MS, **extra) -> dict:
        now = int(self.clock * 1000)
        return keeper_card(name="thong.dang@coderpush.com", kind="GOOGLE_CHAT_READ", tokenIssuedAt=now, tokenExpiresAt=now + lifetime_ms, **extra)

    def test_a_lost_sign_in_is_told_to_the_tenant_owner_once(self) -> None:
        self.setup_platform(self.card_issued())
        self.routes["https://auth.example.com/token"] = lambda body: Response(400, {}, json.dumps({"error": "invalid_grant"}))
        self.clock += 50 * 60
        self.tend()
        (said,) = self.told
        self.assertIn("thong.dang@coderpush.com", said)
        self.assertIn("the refresh token was refused", said)
        self.assertIn("sign in again on the connector's page", said)
        self.assertIn("Khoa, Mina can't use it", said)
        #-- marked: not tried again, not told again
        self.tend()
        self.assertEqual(len(self.told), 1)
        kept = self.connectors.kept_text({"pm1": "Mina", "eng1": "Khoa"}.get, "sec1")
        self.assertIn("its sign-in was lost at", kept)
        self.assertIn("the refresh token was refused", kept)
        self.assertIn("used by Khoa, Mina", kept)

    def test_a_refresh_that_no_longer_extends_it_is_told_before_it_ends(self) -> None:
        self.setup_platform(self.card_issued())
        #-- the provider's sign-in ends in 22 minutes, whatever is refreshed
        self.clock += 45 * 60
        ends = int(self.clock) + 22 * 60
        self.routes["https://auth.example.com/token"] = lambda body: Response(200, {}, json.dumps(
            {"access_token": "at-x", "refresh_token": "rt-x", "expires_in": ends - int(self.clock)}))
        self.tend()
        (said,) = self.told
        self.assertIn("ends at", said)
        self.assertIn("no longer extends it", said)
        self.assertIn("ends at", self.connectors.kept_text(lambda agent: agent, "sec1"))
        #-- not refreshed every minute as the lifetime shrinks: only just before it ends, and not told again
        for _ in range(15):
            self.clock += 60
            self.tend()
        self.assertEqual(len(self.token_posts()), 1)
        self.clock = ends - 50
        self.tend()
        self.assertEqual(len(self.token_posts()), 2)
        self.assertEqual(len(self.told), 1)

    def test_a_usual_refresh_tells_nobody(self) -> None:
        self.setup_platform(self.card_issued())
        self.token_endpoint({"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 3600})
        self.clock += 50 * 60
        self.tend()
        self.assertEqual(self.told, [])
        self.assertIn("signed in, refreshed by you", self.connectors.kept_text(lambda agent: agent, "sec1"))
