"""Secrets in text (design/project-secrets-plan.md, "Secrets in messages"): marked by a person, or shaped like one."""

from __future__ import annotations

import os
import tempfile
import unittest
from types import SimpleNamespace

from agent_runtime import main
from agent_runtime.inner import masked
from agent_runtime.secret_patterns import find, mask, unmarked

URI = "mongodb://nathan:E1h6tUfvXYZ@mongo.tamidi.com:27017/prochain?authSource=admin&tls=true"


class MarkedTest(unittest.TestCase):
    def test_brackets_named_and_spoilers(self) -> None:
        text = "save [[MONGO_URI: mongodb://a:b@c/d]] please, and [[hunter22]] and ||topsecret||"
        self.assertEqual(mask(text), "save [secret] please, and [secret] and [secret]")
        self.assertEqual([(item.name, item.value) for item in find(text)], [("MONGO_URI", "mongodb://a:b@c/d"), (None, "hunter22"), (None, "topsecret")])
        self.assertEqual(unmarked(text), "save mongodb://a:b@c/d please, and hunter22 and topsecret")

    def test_a_fenced_block_for_many_lines(self) -> None:
        text = "the key:\n```secret\nline one\nline two\n```\nthanks"
        self.assertEqual(mask(text), "the key:\n[secret]\nthanks")
        self.assertEqual(find(text)[0].value, "line one\nline two")

    def test_shell_and_wiki_like_text_isnt_a_secret(self) -> None:
        for text in ("if [[ -f x ]]; then a || b || c; fi", "[a note] and [x](https://example.com)", "||"):
            self.assertEqual(mask(text), text)


class ShapesTest(unittest.TestCase):
    def test_connection_urls_with_a_password(self) -> None:
        for url in (URI, "postgres://u:p4ssword@db:5432/x", "postgresql+psycopg://u:p4ss@db/x", "mysql://root:p4ss@127.0.0.1/app",
                    "mongodb+srv://u:p4ss@cluster0.example.net/db", "redis://:p4ssw0rd@cache:6379/0", "amqps://u:p4ss@mq/vhost",
                    "jdbc:postgresql://db:5432/x?user=a&password=s3cretpw", "sqlserver://db?pwd=s3cretpw", "https://bot:ghtoken123@github.com/o/r.git"):
            self.assertEqual(mask(f"use {url}."), "use [secret].", url)

    def test_urls_without_a_password_stay(self) -> None:
        for text in ("mongodb://host/db", "postgres://db:5432/x", "https://example.com/a?b=c", "API_URL=http://localhost:4000"):
            self.assertEqual(mask(text), text)

    def test_named_values(self) -> None:
        self.assertEqual(mask(f"MONGO_NATHAN_URI={URI}"), "MONGO_NATHAN_URI=[secret]")
        self.assertEqual(find(f"MONGO_NATHAN_URI={URI}")[0].name, "MONGO_NATHAN_URI")
        self.assertEqual(mask('DB_PASSWORD="my pass word"'), 'DB_PASSWORD="[secret]"')
        self.assertEqual(mask("API_TOKEN: abcdef123456"), "API_TOKEN: [secret]")
        for reference in ("PASSWORD=$DB_PASSWORD", "TOKEN=${{ secrets.X }}", "PASSWORD=<yours>", "PASSWORD=abc"):
            self.assertEqual(mask(reference), reference)

    def test_keys_and_tokens(self) -> None:
        pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----"
        self.assertEqual(mask(f"key:\n{pem}\n"), "key:\n[secret]\n")
        for token in ("ghp_" + "a1" * 18, "github_pat_" + "a" * 30, "glpat-" + "a" * 20, "sk-ant-api03-" + "a" * 30, "sk-proj-" + "a" * 30,
                      "AIza" + "a" * 35, "AKIAABCDEFGHIJKLMNOP", "sk_live_" + "a" * 24, "123456789:AA" + "a" * 33, "xoxb-1234567890-abc",
                      "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4fwpM"):
            self.assertEqual(mask(f"token {token} here"), "token [secret] here", token)
        self.assertEqual(mask("Authorization: Bearer abcdefgh12345"), "Authorization: Bearer [secret]")

    def test_a_run_records_them_masked(self) -> None:
        self.assertEqual(masked(f"connected to {URI} with s3cret-known", ["s3cret-known"]), "connected to [secret] with [secret]")
        #-- the secretary's reply to the tenant owner alone: only given values, never shapes
        self.assertEqual(masked(f"it is [[{URI}]]", [], shapes=False), f"it is [[{URI}]]")


class GivenTest(unittest.TestCase):
    def agent(self, state: str, role: str = "PROJECT_MANAGER") -> SimpleNamespace:
        agent = SimpleNamespace(secrets_dir=os.path.join(state, "secrets"), config={"role": role})
        agent.write_secret = lambda name, value: main.Agent.write_secret(agent, name, value)
        agent.keep_secret = lambda value, name=None: main.Agent.keep_secret(agent, value, name)
        return agent

    def test_an_agent_gets_where_it_is_kept_never_the_value(self) -> None:
        with tempfile.TemporaryDirectory() as state:
            agent = self.agent(state)
            said = main.Agent.keep_given(agent, f"MONGO_NATHAN_URI={URI} and [[hunter22]]")
            self.assertEqual(said, "MONGO_NATHAN_URI=[a secret, saved in your secret store as MONGO_NATHAN_URI] and "
                                   "[a secret, saved in your secret store as secret]")
            with open(os.path.join(state, "secrets", "MONGO_NATHAN_URI")) as handle:
                self.assertEqual(handle.read(), URI)

    def test_the_secretary_reads_it_and_keeps_it(self) -> None:
        with tempfile.TemporaryDirectory() as state:
            agent = self.agent(state, "SECRETARY")
            self.assertEqual(main.Agent.keep_given(agent, "save [[DB: postgres://u:p4ss@db/x]]"), "save postgres://u:p4ss@db/x")
            self.assertTrue(os.path.exists(os.path.join(state, "secrets", "DB")))


if __name__ == "__main__":
    unittest.main()
