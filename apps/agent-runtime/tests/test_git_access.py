"""Git access by role (docs/agent-git-access-plan.md §1, §4 Runtime; docs/connector-sign-in-plan.md §6): an engineer's
and a PM's SSH key set up in its home; no token minted for a PM, and no gh or az set up with one."""

import base64
import os
import stat
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from agent_runtime import git_key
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
                    "toRemove": False, "createdAt": 1}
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
        self.assertTrue(any("git key set up" in line for line in self.logs))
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

    def test_an_engineer_and_a_pm_have_one_a_secretary_none(self) -> None:
        self.sync()
        self.sync({**self.CONFIG, "role": "SECRETARY"})
        self.assertFalse(self.key.present())
        self.assertEqual(self.platform.call.call_count, 1)
        #-- a PM gets its key like an engineer (a revert, reading code)
        self.sync({**self.CONFIG, "agentId": "pm1", "role": "PROJECT_MANAGER", "gitKeyVersion": "v2"})
        self.assertTrue(self.key.present())
        self.assertEqual(self.platform.call.call_count, 2)
        self.assertEqual(self.opened[-1], "t/agent/pm1/git-key/ref1")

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

    def test_checked_with_ls_remote_on_one_of_its_repositories(self) -> None:
        self.run.return_value = done(0)
        repos = [Repo(GITHUB, "shop", "acme"), Repo(AZURE, "billing", "acme", "fin")]
        self.assertTrue(self.key.check(repos))
        command = self.run.call_args.args[0]
        self.assertEqual(command[-3:], ["ls-remote", "--heads", "git@github.com:acme/shop.git"])
        self.assertIn(f"-F {self.key.config_path}", self.run.call_args.kwargs["env"]["GIT_SSH_COMMAND"])
        self.run.return_value = done(128, err="git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.")
        self.assertFalse(self.key.check(repos))
        self.assertIn("Could not read from remote repository", self.logs[-1])
        self.assertIsNone(self.key.check([]))
        self.assertEqual(git_key.remote_url(Repo(AZURE, "billing", "acme", "fin")), "git@ssh.dev.azure.com:v3/acme/fin/billing")


    def test_each_code_hosts_check_reports_its_result(self) -> None:
        self.run.return_value = done(0)
        results: list = []
        self.key.check_all([([Repo(GITHUB, "shop", "acme")], results.append), ([], results.append)])
        #-- nothing to check: nothing said
        self.assertEqual(results, [True])


class TokenMaskTest(unittest.TestCase):
    def test_installation_tokens_and_entra_tokens_are_masked(self) -> None:
        ghs = "ghs_16C7e42F292c6912E7710c838347Ae178B4a"
        jwt = "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiI0OTliODRhYyJ9.Zm9vYmFyYmF6cXV4c2lnbmF0dXJl"
        text = masked(f"GH_TOKEN={ghs} curl -H 'Authorization: Bearer {jwt}'", [])
        self.assertNotIn(ghs, text)
        self.assertNotIn(jwt, text)
        self.assertEqual(text.count("[secret]"), 2)

    def test_the_agents_secrets_include_its_connector_tokens(self) -> None:
        from agent_runtime import main

        agent = main.Agent.__new__(main.Agent)
        agent.secrets_dir = "/nonexistent"
        agent.connectors = SimpleNamespace(tokens=lambda: ["gho_" + "d" * 36])
        self.assertEqual(agent.secrets(), ["gho_" + "d" * 36])


class NoMintedTokensTest(unittest.TestCase):
    def test_host_tokens_are_gone(self) -> None:
        import importlib.util

        from agent_runtime import main

        self.assertIsNone(importlib.util.find_spec("agent_runtime.host_tokens"))
        self.assertFalse(hasattr(main.Agent, "tend_tokens"))

    def test_a_pm_is_told_of_its_ssh_key_and_no_cli(self) -> None:
        from agent_runtime.tasks import TaskLoop

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "PROJECT_MANAGER"}, git_key=SimpleNamespace(present=lambda: True))
        text = loop.code_hosts_text()
        self.assertIn("over SSH with your own key", text)
        self.assertIn("there is no gh or az", text)
        loop.agent.git_key = SimpleNamespace(present=lambda: False)
        self.assertEqual(loop.code_hosts_text(), "")

    def test_an_engineer_reviews_over_git_and_hands_the_comments_to_its_pm(self) -> None:
        from agent_runtime.tasks import TaskLoop

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "ENGINEER"}, git_key=SimpleNamespace(present=lambda: True))
        text = loop.code_hosts_text()
        self.assertIn("you never open, review, comment on, approve or merge one", text)
        self.assertIn("git fetch origin pull/<n>/head", text)
        self.assertIn("your PM submits them", text)


if __name__ == "__main__":
    unittest.main()
