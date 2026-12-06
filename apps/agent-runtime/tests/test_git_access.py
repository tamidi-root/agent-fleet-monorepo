"""Git access by role (docs/agent-git-access-plan.md §1, §4 Runtime): an engineer's SSH key set up in its home, a PM's
host tokens minted from its own identity and used by git, the hosts' CLIs and the connector's MCP server."""

import base64
import json
import os
import stat
import subprocess
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from agent_runtime import git_key, host_tokens
from agent_runtime.connectors import Connectors, Offered, identity_context
from agent_runtime.git_guard import AZURE, GITHUB, Repo
from agent_runtime.inner import masked


def rsa_key() -> tuple[rsa.RSAPrivateKey, str]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    return key, pem


KEY, PEM = rsa_key()
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH).decode()


def done(code: int = 0, out: str = "", err: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], code, out, err)


class GitKeyTest(unittest.TestCase):
    CONFIG = {"tenantId": "t", "agentId": "eng1", "name": "Minh", "role": "ENGINEER", "gitKeyVersion": "v1"}

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.logs: list[str] = []
        self.run = mock.Mock(return_value=done(1))
        self.key = git_key.GitKey(self.dir.name, self.logs.append, run=self.run)
        self.row = {"id": "k1", "agentId": "eng1", "ref": "ref1", "publicKey": PUBLIC + " Minh", "privateKey": {"sealed": 1},
                    "addedGithub": True, "addedAzure": False, "toRemove": False, "createdAt": 1}
        self.platform = mock.Mock()
        self.platform.call.side_effect = lambda method, path, body=None: {"key": self.row}
        self.opened: list[str] = []

        def open_json(envelope, context):
            self.opened.append(context)
            return {"privateKey": PEM}

        self.open_json = open_json

    def sync(self, config: dict | None = None, repos=None) -> None:
        self.key.sync(self.platform, self.open_json, config or self.CONFIG, repos)

    def read(self, path: str) -> str:
        with open(path, encoding="utf-8") as handle:
            return handle.read()

    def test_the_key_is_set_up_in_the_agents_home(self) -> None:
        self.sync()
        self.assertEqual(self.opened, ["t/agent/eng1/git-key/ref1"])
        ssh = os.path.join(self.dir.name, "home", ".ssh")
        key_file = os.path.join(ssh, "agent_git_key")
        self.assertEqual(stat.S_IMODE(os.stat(key_file).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(ssh).st_mode), 0o700)
        #-- in OpenSSH's own format, and the same key as the platform's public half
        self.assertTrue(self.read(key_file).startswith("-----BEGIN OPENSSH PRIVATE KEY-----"))
        self.assertEqual(self.read(key_file + ".pub").split()[:2], PUBLIC.split()[:2])
        config = self.read(os.path.join(ssh, "config"))
        self.assertIn("Host github.com ssh.dev.azure.com", config)
        self.assertIn(f"IdentityFile {key_file}", config)
        self.assertIn("IdentitiesOnly yes", config)
        self.assertIn("StrictHostKeyChecking yes", config)
        known = self.read(os.path.join(ssh, "known_hosts_fleet"))
        self.assertIn("github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl", known)
        self.assertIn("ssh.dev.azure.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7Hr1oTWqNqOlzGJOfGJ4NakVyIzf1rXYd4d7wo6jBlkLvCA4odBlL0mDUyZ0", known)
        self.assertTrue(any("added on GitHub" in line for line in self.logs))
        #-- nothing of the key in the log
        self.assertFalse(any("PRIVATE" in line for line in self.logs))

    def test_pinned_host_keys_match_the_published_fingerprints(self) -> None:
        published = {
            ("github.com", "ssh-ed25519"): "+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
            ("github.com", "ecdsa-sha2-nistp256"): "p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM",
            ("github.com", "ssh-rsa"): "uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
            ("ssh.dev.azure.com", "ssh-rsa"): "ohD8VZEXGWo6Ez8GSEJQ9WpafgLFsOfLOtGGQCQo6Og",
        }
        import hashlib

        found = {}
        for line in git_key.KNOWN_HOSTS:
            host, kind, blob = line.split()
            found[(host, kind)] = base64.b64encode(hashlib.sha256(base64.b64decode(blob)).digest()).decode().rstrip("=")
        self.assertEqual(found, published)

    def test_the_agents_own_ssh_config_is_kept(self) -> None:
        ssh = os.path.join(self.dir.name, "home", ".ssh")
        os.makedirs(ssh)
        with open(os.path.join(ssh, "config"), "w", encoding="utf-8") as handle:
            handle.write("Host staging\n    HostName 10.0.0.5\n")
        self.sync()
        self.row = {**self.row, "ref": "ref2"}
        self.sync({**self.CONFIG, "gitKeyVersion": "v2"})
        config = self.read(os.path.join(ssh, "config"))
        self.assertEqual(config.count(git_key.BLOCK_START), 1)
        self.assertIn("HostName 10.0.0.5", config)
        self.key.remove()
        self.assertEqual(self.read(os.path.join(ssh, "config")).strip(), "Host staging\n    HostName 10.0.0.5")

    def test_fetched_again_only_when_its_version_changes_or_its_files_go(self) -> None:
        self.sync()
        self.sync()
        self.assertEqual(self.platform.call.call_count, 1)
        self.sync({**self.CONFIG, "gitKeyVersion": "v2"})
        self.assertEqual(self.platform.call.call_count, 2)
        #-- a new computer (or the files lost): restored before the first git call
        os.remove(self.key.key_path)
        self.sync({**self.CONFIG, "gitKeyVersion": "v2"})
        self.assertEqual(self.platform.call.call_count, 3)
        self.assertTrue(self.key.present())

    def test_removed_when_marked_to_remove_or_gone(self) -> None:
        self.sync()
        self.row = {**self.row, "toRemove": True}
        self.sync({**self.CONFIG, "gitKeyVersion": "v2"})
        self.assertFalse(self.key.present())
        self.assertFalse(os.path.exists(self.key.known_hosts_path))
        self.assertFalse(os.path.exists(self.key.config_path))
        #-- gone stays gone: not fetched again at every sync
        self.sync({**self.CONFIG, "gitKeyVersion": "v2"})
        self.assertEqual(self.platform.call.call_count, 2)
        self.row = None
        self.sync({**self.CONFIG, "gitKeyVersion": "v3"})
        self.assertFalse(self.key.present())

    def test_only_an_engineer_has_one(self) -> None:
        self.sync()
        self.sync({**self.CONFIG, "role": "PROJECT_MANAGER"})
        self.assertFalse(self.key.present())
        self.assertEqual(self.platform.call.call_count, 1)

    def test_a_key_not_readable_yet_or_not_matching_is_not_set_up(self) -> None:
        self.open_json = mock.Mock(side_effect=RuntimeError("no wrap for this computer yet"))
        self.sync()
        self.assertFalse(self.key.present())
        #-- tried again at the next sync (key sync adds the wrap)
        self.open_json = lambda envelope, context: {"privateKey": PEM}
        self.sync()
        self.assertTrue(self.key.present())
        self.key.remove()
        _, other = rsa_key()
        self.open_json = lambda envelope, context: {"privateKey": other}
        self.sync({**self.CONFIG, "gitKeyVersion": "v9"})
        self.assertFalse(self.key.present())
        self.assertTrue(any("doesn't match" in line for line in self.logs))

    def test_its_git_identity_unless_already_set(self) -> None:
        self.sync()
        gitconfig = os.path.join(self.dir.name, "home", ".gitconfig")
        set_calls = [call.args[0] for call in self.run.call_args_list if "--get" not in call.args[0]]
        self.assertEqual(set_calls, [["git", "config", "--file", gitconfig, "user.name", "Minh"],
                                     ["git", "config", "--file", gitconfig, "user.email", f"eng1@{git_key.NO_REPLY_DOMAIN}"]])
        #-- once per name; an identity the agent set itself is kept
        self.run.reset_mock(return_value=True)
        self.run.return_value = done(0, "Someone\n")
        self.sync({**self.CONFIG, "name": "Minh Tran"})
        self.assertFalse([call for call in self.run.call_args_list if "--get" not in call.args[0]])

    def test_checked_with_ls_remote_on_a_host_it_is_added_to(self) -> None:
        self.run.return_value = done(0)
        repos = [Repo(AZURE, "billing", "acme", "fin"), Repo(GITHUB, "shop", "acme")]
        self.key.added = {"github": True, "azure": False}
        self.assertTrue(self.key.check(repos))
        command = self.run.call_args.args[0]
        self.assertEqual(command[-3:], ["ls-remote", "--heads", "git@github.com:acme/shop.git"])
        self.assertIn(f"-F {self.key.config_path}", self.run.call_args.kwargs["env"]["GIT_SSH_COMMAND"])
        self.run.return_value = done(128, err="git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.")
        self.assertFalse(self.key.check(repos))
        self.assertIn("Could not read from remote repository", self.logs[-1])
        self.assertIsNone(self.key.check([Repo(AZURE, "billing", "acme", "fin")]))
        self.assertEqual(git_key.remote_url(Repo(AZURE, "billing", "acme", "fin")), "git@ssh.dev.azure.com:v3/acme/fin/billing")


class MintTest(unittest.TestCase):
    def test_a_github_installation_token_from_the_apps_jwt(self) -> None:
        sent = {}

        def post(url, data, headers):
            sent.update(url=url, data=data, headers=headers)
            return {"token": "ghs_" + "a" * 36, "expires_at": "2026-12-06T10:00:00Z"}

        now = time.time()
        token, ends = host_tokens.mint_github({"appId": "123", "privateKey": PEM, "installationId": "456"}, post=post)
        self.assertEqual((token, ends), ("ghs_" + "a" * 36, 1796551200.0))
        self.assertEqual(sent["url"], "https://api.github.com/app/installations/456/access_tokens")
        jwt = sent["headers"]["authorization"].removeprefix("Bearer ")
        header, payload, signature = jwt.split(".")
        unb64 = lambda part: base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))  # noqa: E731
        claims = json.loads(unb64(payload))
        self.assertEqual(json.loads(unb64(header)), {"alg": "RS256", "typ": "JWT"})
        self.assertEqual(claims["iss"], "123")
        self.assertLessEqual(abs(claims["iat"] - (now - 60)), 2)
        self.assertLessEqual(claims["exp"] - claims["iat"], 600)
        KEY.public_key().verify(unb64(signature), f"{header}.{payload}".encode(), padding.PKCS1v15(), hashes.SHA256())

    def test_an_entra_token_for_azure_devops_by_client_credentials(self) -> None:
        sent = {}

        def post(url, data, headers):
            sent.update(url=url, data=data.decode(), headers=headers)
            return {"access_token": "eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ4In0.c2lnbmF0dXJlc2lnbmF0dXJl", "expires_in": 3599}

        token, ends = host_tokens.mint_azure({"tenantId": "tid", "clientId": "cid", "clientSecret": "shh"}, post=post)
        self.assertTrue(token.startswith("eyJ"))
        self.assertAlmostEqual(ends, time.time() + 3599, delta=5)
        self.assertEqual(sent["url"], "https://login.microsoftonline.com/tid/oauth2/v2.0/token")
        self.assertIn("grant_type=client_credentials", sent["data"])
        self.assertIn("scope=499b84ac-1321-427f-aa17-267ca6975798%2F.default", sent["data"])

    def test_an_incomplete_identity_or_a_refusal_is_a_mint_error(self) -> None:
        with self.assertRaises(host_tokens.MintError):
            host_tokens.mint_github({"appId": "1", "privateKey": PEM}, post=mock.Mock())
        with self.assertRaises(host_tokens.MintError):
            host_tokens.mint_azure({"tenantId": "t", "clientId": "c", "clientSecret": "s"}, post=mock.Mock(return_value={}))


class HostTokensTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.logs: list[str] = []
        self.minted = 0

        def post(url, data, headers):
            self.minted += 1
            if "github" in url:
                return {"token": f"ghs_{self.minted:036d}", "expires_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))}
            return {"access_token": f"eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ{self.minted:08d}.c2lnbmF0dXJlc2lnbmF0dXJl", "expires_in": 3600}

        self.post = mock.Mock(side_effect=post)
        self.tokens = host_tokens.HostTokens(self.dir.name, self.logs.append, post=self.post, run=mock.Mock(return_value=done(1)))
        self.github = SimpleNamespace(id="c1", name="GitHub", kind="GITHUB", identity={"appId": "1", "privateKey": PEM, "installationId": "2"})
        self.azure = SimpleNamespace(id="c2", name="Azure DevOps", kind="AZURE_DEVOPS", identity={"tenantId": "t", "clientId": "c", "clientSecret": "s"})

    def path(self, *parts: str) -> str:
        return os.path.join(self.dir.name, "home", *parts)

    def test_minted_once_renewed_before_the_end_and_dropped_with_the_identity(self) -> None:
        now = time.time()
        self.assertTrue(self.tokens.tend([self.github, self.azure], now))
        self.assertEqual(self.minted, 2)
        first = self.tokens.token_for("c1")
        self.assertTrue(first.startswith("ghs_"))
        self.assertFalse(self.tokens.tend([self.github, self.azure], now + 60))
        self.assertEqual(self.minted, 2)
        #-- ten minutes before the end: renewed
        self.tokens.tend([self.github, self.azure], now + 3600 - 9 * 60)
        self.assertEqual(self.minted, 4)
        self.assertNotEqual(self.tokens.token_for("c1"), first)
        self.tokens.tend([self.azure], now + 3600)
        self.assertIsNone(self.tokens.token_for("c1"))
        self.assertFalse(os.path.exists(self.path(".fleet", "github-token")))
        #-- never in the log
        self.assertFalse(any("ghs_" in line or "eyJ" in line for line in self.logs))

    def test_a_failed_mint_is_tried_again_a_minute_later(self) -> None:
        self.post.side_effect = host_tokens.MintError("HTTP 401")
        now = time.time()
        self.tokens.tend([self.github], now)
        self.tokens.tend([self.github], now + 30)
        self.assertEqual(self.post.call_count, 1)
        self.tokens.tend([self.github], now + 61)
        self.assertEqual(self.post.call_count, 2)
        self.assertIn("no token minted (HTTP 401)", self.logs[-1])

    def test_written_for_the_terminal_and_git(self) -> None:
        self.tokens.tend([self.github, self.azure])
        token_file = self.path(".fleet", "github-token")
        self.assertEqual(stat.S_IMODE(os.stat(token_file).st_mode), 0o600)
        with open(token_file, encoding="utf-8") as handle:
            self.assertEqual(handle.read().strip(), self.tokens.token_for("c1"))
        helper = self.path(".fleet", "bin", "git-credential-fleet")
        #-- git's credential helper answers with the current token, by host
        for host, user, kind in (("github.com", "x-access-token", "c1"), ("dev.azure.com", "fleet", "c2")):
            out = subprocess.run(["sh", helper, "get"], input=f"protocol=https\nhost={host}\n\n", capture_output=True, text=True, check=True).stdout
            self.assertEqual(out, f"username={user}\npassword={self.tokens.token_for(kind)}\n")
        self.assertEqual(subprocess.run(["sh", helper, "get"], input="protocol=https\nhost=gitlab.com\n\n", capture_output=True, text=True, check=True).stdout, "")
        #-- gh and az read the token at each call; the shell exports it and puts the wrappers first
        with open(self.path(".fleet", "bin", "gh"), encoding="utf-8") as handle:
            self.assertIn("GH_TOKEN=", handle.read())
        with open(self.path(".fleet", "bin", "az"), encoding="utf-8") as handle:
            self.assertIn("AZURE_DEVOPS_EXT_PAT=", handle.read())
        out = subprocess.run(["sh", self.path(".fleet", "bin", "azure-devops-token")], capture_output=True, text=True, check=True).stdout
        self.assertEqual(out.strip(), self.tokens.token_for("c2"))
        env = subprocess.run(["sh", "-c", f'. "{self.path(".fleet", "env.sh")}"; echo "$PATH|$GH_TOKEN"'], capture_output=True, text=True, check=True).stdout.strip()
        self.assertTrue(env.startswith(self.path(".fleet", "bin") + ":"))
        self.assertTrue(env.endswith("|" + self.tokens.token_for("c1")))
        with open(self.path(".bashrc"), encoding="utf-8") as handle:
            self.assertEqual(handle.read().count(host_tokens.BASHRC_LINE), 1)
        added = [call.args[0] for call in self.tokens.run.call_args_list if "--add" in call.args[0]]
        self.assertEqual([command[-2] for command in added], ["credential.https://github.com.helper", "credential.https://dev.azure.com.helper"])

    def test_the_credential_helper_works_with_real_git(self) -> None:
        tokens = host_tokens.HostTokens(self.dir.name, self.logs.append, post=self.post)
        tokens.tend([self.github])
        gitconfig = self.path(".gitconfig")
        env = {**os.environ, "HOME": self.path(), "GIT_CONFIG_NOSYSTEM": "1"}
        out = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\npath=acme/shop.git\n\n", capture_output=True, text=True, env=env, check=True).stdout
        self.assertIn(f"password={tokens.token_for('c1')}", out)
        #-- gone with the identity
        tokens.tend([])
        with open(gitconfig, encoding="utf-8") as handle:
            self.assertNotIn("git-credential-fleet", handle.read())


class ConnectorIdentityTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.connectors = Connectors(self.dir.name, lambda _: None, lister=mock.Mock(return_value=[]))

    def test_the_identity_is_opened_for_this_agent_and_skills_kept(self) -> None:
        card = {"id": "c1", "ref": "ref1", "name": "GitHub", "kind": "GITHUB", "access": "READ_WRITE", "auth": "PER_AGENT", "projects": [{"projectId": "p1"}],
                "identity": {"sealed": 1}, "skills": ["release-watch-github"], "serverUrl": "https://api.githubcopilot.com/mcp/"}
        platform = mock.Mock()
        platform.call.return_value = {"connectors": [card]}
        contexts = []

        def open_json(envelope, context):
            contexts.append(context)
            return {"appId": "1", "privateKey": "k", "installationId": "2"}

        self.connectors.sync(platform, open_json, "t", "v1", agent_id="pm1")
        (item,) = self.connectors.offered
        self.assertEqual(contexts, ["t/agent/pm1/connector/ref1/identity"])
        self.assertEqual(identity_context("t", "pm1", "ref1"), contexts[0])
        self.assertEqual((item.skills, item.identity["appId"]), (["release-watch-github"], "1"))

    def offered(self, id: str = "c1", **extra) -> Offered:
        return Offered(id=id, ref="r", name="GitHub", kind="GITHUB", access="READ_WRITE", auth="PER_AGENT", details={"url": "https://mcp.example/"},
                       shared=None, projects=[], connection=None, identity={"appId": "1"}, **extra)

    def test_a_minted_token_replaces_what_the_agent_made(self) -> None:
        item = self.offered()
        self.connectors.offered = [item]
        self.connectors._keep(item, {"credential": "github_pat_old"})
        self.connectors.minted = lambda connector_id: "ghs_" + "b" * 36
        self.assertEqual(self.connectors.server_config(item), {"url": "https://mcp.example/", "transport": "http", "headers": {"Authorization": "Bearer ghs_" + "b" * 36}})
        #-- a server it runs gets it in the catalog's variable
        command = self.offered("c2", secret_env="GITHUB_PERSONAL_ACCESS_TOKEN")
        self.connectors._keep(command, {"command": ["github-mcp-server", "stdio"], "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": "github_pat_old"}})
        config = self.connectors.server_config(command)
        self.assertEqual(config["env"], {"GITHUB_PERSONAL_ACCESS_TOKEN": "ghs_" + "b" * 36})
        #-- no token yet: the identity isn't a connection
        self.connectors.minted = lambda connector_id: None
        self.assertEqual(self.connectors.connection_of(item), {"credential": "github_pat_old"})

    def test_checked_once_a_token_is_there(self) -> None:
        item = self.offered()
        self.connectors.offered = [item]
        platform = mock.Mock()
        self.connectors.minted = lambda connector_id: None
        self.connectors.check_minted(platform)
        self.connectors.lister.assert_not_called()
        self.connectors.minted = lambda connector_id: "ghs_" + "c" * 36
        self.connectors.check_minted(platform)
        self.assertEqual(item.tools, [])
        platform.call.assert_called_once_with("PUT", "/agent-runtime/connections/c1", {"status": "CONNECTED"})
        self.assertIn("connected with your own identity", self.connectors.describe())


class TokenMaskTest(unittest.TestCase):
    def test_installation_tokens_and_entra_tokens_are_masked(self) -> None:
        ghs = "ghs_16C7e42F292c6912E7710c838347Ae178B4a"
        jwt = "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiI0OTliODRhYyJ9.Zm9vYmFyYmF6cXV4c2lnbmF0dXJl"
        text = masked(f"GH_TOKEN={ghs} curl -H 'Authorization: Bearer {jwt}'", [])
        self.assertNotIn(ghs, text)
        self.assertNotIn(jwt, text)
        self.assertEqual(text.count("[secret]"), 2)

    def test_the_agents_secrets_include_its_host_tokens(self) -> None:
        from agent_runtime import main

        agent = main.Agent.__new__(main.Agent)
        agent.secrets_dir = "/nonexistent"
        agent.host_tokens = SimpleNamespace(values=lambda: ["ghs_" + "d" * 36])
        self.assertEqual(agent.secrets(), ["ghs_" + "d" * 36])


if __name__ == "__main__":
    unittest.main()
