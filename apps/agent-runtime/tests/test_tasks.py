import importlib.util
import os
import tempfile
import unittest
import unittest.mock

from agent_runtime.llm import ModelError, parse_json
from agent_runtime.tasks import Workspace, check_hand_in, check_review, check_task_content, event_context, same_call, task_context


class TaskContentTest(unittest.TestCase):
    def test_a_description_needs_a_summary_and_verifiable_outcomes(self) -> None:
        self.assertEqual(
            check_task_content({"summary": " Add slugify ", "outcome": ["tests pass", " "], "context": ""}),
            {"summary": "Add slugify", "outcome": ["tests pass"]},
        )
        for bad in [None, [], {"outcome": ["x"]}, {"summary": "x"}, {"summary": "x", "outcome": []}, {"summary": "x", "outcome": ["y"] * 13}]:
            with self.assertRaises(ValueError):
                check_task_content(bad)

    def test_contexts_match_the_typescript_ones(self) -> None:
        self.assertEqual(task_context("t", "r", "content"), "t/task/r/content")
        self.assertEqual(event_context("t", "r", "e"), "t/task/r/event/e")


class WorkspaceTest(unittest.TestCase):
    def test_files_and_commands_stay_in_the_workspace(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            work = Workspace(os.path.join(root, "w"))
            work.write({"path": "pkg/a.py", "content": "print(1)"})
            self.assertEqual(work.read({"path": "pkg/a.py"}), "print(1)")
            with self.assertRaises(ValueError):
                work.write({"path": "../escape.txt", "content": "x"})
            self.assertEqual(work.collect(["pkg/a.py", "missing.txt"]), [{"name": "pkg/a.py", "content": "print(1)"}])
            self.assertEqual(work.collect([os.path.join(work.root, "pkg/a.py"), "/etc/passwd"]), [{"name": "pkg/a.py", "content": "print(1)"}])
            self.assertEqual(work.put_files([{"name": "b.md", "content": "hi"}], "parts/1-minh"), ["parts/1-minh/b.md"])


class FinisherChecksTest(unittest.TestCase):
    def test_a_hand_in_covers_every_criterion(self) -> None:
        check = check_hand_in(2)
        self.assertIn("[1]", check({"evidence": [{"criterion": 0, "evidence": "tests pass"}], "deliverables": []}) or "")
        self.assertIn("[1]", check({"evidence": [{"criterion": 0, "evidence": "ok"}, {"criterion": 1, "evidence": " "}]}) or "")
        self.assertIsNone(check({"evidence": [{"criterion": 0, "evidence": "ok"}, {"criterion": 1, "evidence": "ran it"}]}))

    def test_a_review_is_consistent_with_its_verdicts(self) -> None:
        check = check_review(2)
        both = lambda a, b: [{"criterion": 0, "met": a}, {"criterion": 1, "met": b}]  # noqa: E731
        self.assertIn("[1]", check({"criteria": both("yes", "")[:1], "verdict": "ACCEPT", "feedback": "x"}) or "")
        self.assertIn("REOPEN", check({"criteria": both("yes", "no"), "verdict": "ACCEPT", "feedback": "x"}) or "")
        self.assertIn("partly", check({"criteria": both("yes", "partly"), "verdict": "ACCEPT", "feedback": "x"}) or "")
        self.assertIn("followups", check({"criteria": both("yes", "partly"), "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x"}) or "")
        self.assertIsNone(check({"criteria": both("yes", "partly"), "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x", "followups": {"summary": "s", "outcome": ["o"]}}))
        self.assertIn("feedback", check({"criteria": both("yes", "yes"), "verdict": "ACCEPT", "feedback": " "}) or "")
        self.assertIsNone(check({"criteria": both("no", "yes"), "verdict": "REOPEN", "feedback": "fix it"}))


class ProofTest(unittest.TestCase):
    def test_evidence_must_be_proof_a_reviewer_can_see(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            work = Workspace(root)
            work.write({"path": "shot.png", "content": "png"})
            work.write({"path": "README.md", "content": "# x"})
            captured = [
                {"tool": "terminal", "input": "python3 -m unittest discover -s tests", "output": "OK", "failed": False},
                {"tool": "git_create_pull_request", "input": '{"title": "Add slugify", "base": "main"}', "output": "PR #12 opened", "failed": False},
            ]
            check = check_hand_in(3, captured, work, proof=True)
            good = [
                {"criterion": 0, "evidence": "tests pass", "tool": "terminal", "call": "python3 -m unittest   discover -s tests"},
                {"criterion": 1, "evidence": "the page", "screenshot": "shot.png"},
                {"criterion": 2, "evidence": "documented", "file": "README.md"},
            ]
            self.assertIsNone(check({"evidence": good}))
            invented = [dict(good[0], call="pytest -q"), *good[1:]]
            self.assertIn("no terminal call matching", check({"evidence": invented}) or "")
            #-- any tool counts, an MCP server's included: the PR it opened proves the criterion
            via_pr = [dict(good[0], tool="git_create_pull_request", call="Add slugify"), *good[1:]]
            self.assertIsNone(check({"evidence": via_pr}))
            self.assertIn("both its tool", check({"evidence": [dict(good[0], tool=None), *good[1:]]}) or "")
            self.assertIn("isn't in the workspace", check({"evidence": [good[0], dict(good[1], screenshot="missing.png"), good[2]]}) or "")
            self.assertIn("PNG or JPEG", check({"evidence": [good[0], dict(good[1], screenshot="README.md"), good[2]]}) or "")
            self.assertIn("needs a tool call", check({"evidence": [good[0], good[1], {"criterion": 2, "evidence": "trust me"}]}) or "")
            #-- without proof (a manager writing a parent's hand-in from its parts' evidence), coverage is enough
            self.assertIsNone(check_hand_in(1)({"evidence": [{"criterion": 0, "evidence": "part 0 shows it"}]}))
        self.assertTrue(same_call("python3 -m unittest", "cd /work && python3 -m unittest -v"))
        self.assertFalse(same_call("pytest -q", "python3 -m unittest"))
        self.assertFalse(same_call("", "anything"))

    def test_content_carries_files_and_the_integration_flag(self) -> None:
        content = check_task_content({"summary": "Integrate", "outcome": ["it works"], "files": [{"name": "a/x.py", "content": "1"}, {"name": " ", "content": "2"}], "integration": True})
        self.assertEqual(content["files"], [{"name": "a/x.py", "content": "1"}])
        self.assertTrue(content["integration"])
        self.assertNotIn("integration", check_task_content({"summary": "x", "outcome": ["y"], "integration": "yes"}))


class SmokeTest(unittest.TestCase):
    def test_only_the_deployed_host_is_reachable(self) -> None:
        from unittest import mock

        from agent_runtime import inner, tasks

        with mock.patch.object(inner, "Helper", inner.Helper):
            helper = tasks.smoke_helper("https://preview.tamidi.dev/app")
        self.assertIn("Refused", helper.run({"url": "https://evil.example.com/"}))
        self.assertIn("Refused", helper.run({"url": "file:///etc/passwd"}))
        self.assertIn("Refused", helper.run({"url": "/x", "method": "TRACE"}))


class TokenCostTest(unittest.TestCase):
    def test_cache_reads_are_discounted_per_provider(self) -> None:
        from agent_runtime.llm import token_cost

        #-- the measured default run: 114,171 input (106,295 read, 7,858 written), 5,842 output on Sonnet ($3 / $15)
        self.assertAlmostEqual(token_cost("ANTHROPIC", "claude-sonnet-5-5", 114171, 106295, 7858, 5842), 0.1486, places=3)
        self.assertAlmostEqual(token_cost("LITELLM", "claude-sonnet-5-5", 1000, 1000, 0, 0), 0.003, places=6)
        self.assertAlmostEqual(token_cost("OPENAI", "gpt-5", 1000, 1000, 0, 0), 0.000125, places=7)


class JsonTest(unittest.TestCase):
    def test_the_first_object_in_an_answer(self) -> None:
        self.assertEqual(parse_json('Sure:\n```json\n{"action": "task"}\n```'), {"action": "task"})
        with self.assertRaises(ModelError):
            parse_json("no json here")


class MyProfileTest(unittest.TestCase):
    def test_the_agent_reads_its_profile_and_gets_its_avatar_as_a_file(self) -> None:
        import io

        from agent_runtime import tasks
        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as root:
            platform = unittest.mock.Mock()
            platform.call.return_value = {"id": "a1", "name": "Lisa", "role": "SECRETARY", "email": "lisa@example.com", "avatarUrl": "https://cdn.example/avatars/agent/x.jpg?sig=1"}
            loop = TaskLoop(platform, None, Memory(os.path.join(root, "m.db")), root, None, print)  # type: ignore[arg-type]
            with unittest.mock.patch.object(tasks.urllib.request, "urlopen", return_value=io.BytesIO(b"jpeg")):
                text = loop.profile_helper().run({})
            platform.call.assert_called_with("GET", "/agent-runtime/me")
            saved = os.path.join(root, "profile", "avatar.jpg")
            self.assertIn("name: Lisa", text)
            self.assertIn(f"avatar: saved at {saved}", text)
            with open(saved, "rb") as handle:
                self.assertEqual(handle.read(), b"jpeg")


if __name__ == "__main__":
    unittest.main()


class ProfileTest(unittest.TestCase):
    def test_a_teammate_profile_has_skills_load_record_and_memory(self) -> None:
        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as root:
            memory = Memory(os.path.join(root, "m.db"))
            memory.upsert("review", "Review of Minh: slugify", "ACCEPT; tests good", 0.9)
            memory.upsert("review", "Review of Khoa: count", "REOPEN", 0.9)
            loop = TaskLoop(None, None, memory, root, None, print)  # type: ignore[arg-type]
            text = loop.profile({
                "id": "m1", "name": "Minh", "role": "ENGINEER", "skills": ["task-protocol", "backend"],
                "workload": {"ready": 1, "inProgress": 1, "waiting": 0, "inReview": 0, "nextDeadline": 1796083200000},
                "record": {"done": 3, "firstTime": 2, "reopens": 1, "failed": 0, "onTime": 2, "late": 1},
            })
            self.assertIn("skills: backend", text)
            self.assertIn("1 in progress, 1 queued", text)
            self.assertIn("on time 2/3", text)
            self.assertIn("Review of Minh", text)
            self.assertNotIn("Khoa", text)
            memory.db.close()


class CallInputTest(unittest.TestCase):
    def test_a_terminal_call_reads_as_its_command_any_other_as_its_arguments(self) -> None:
        from agent_runtime.inner import describe_input

        self.assertEqual(describe_input({"command": "pytest -q", "is_input": False, "timeout": None, "reset": False}), "pytest -q")
        self.assertEqual(describe_input({"title": "Add slugify", "body": "", "draft": None}), '{"title": "Add slugify"}')


class MemorySourcesTest(unittest.TestCase):
    """What a piece of work learned keeps the connector calls it came from, so the details can be read again."""

    def setUp(self) -> None:
        from types import SimpleNamespace

        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        self.root = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.root.name, "m.db"))
        self.prompts: list[str] = []

        def ask(system: str, prompt: str, max_tokens: int) -> dict:
            self.prompts.append(prompt)
            return {"nodes": [{
                "type": "service", "title": "Billing API", "summary": "Charges customers monthly",
                "sources": ['mcp:notion/notion-fetch {"id": "page-1"}', "made-up thing"],
            }]}

        class FakeConnectors:
            def connector_of_tool(self, tool: str, servers: list[str]):
                return SimpleNamespace(server="notion") if "notion" in servers and tool.startswith("notion") else None

        agent = SimpleNamespace(config={"name": "Minh", "role": "ENGINEER", "tenantId": "t", "agentId": "a", "projects": []}, connectors=FakeConnectors(), ask=ask)
        self.loop = TaskLoop(None, None, self.memory, self.root.name, agent, lambda _: None)  # type: ignore[arg-type]
        self.task = {"id": "a" * 24}

    def tearDown(self) -> None:
        self.memory.db.close()
        self.root.cleanup()

    def test_connector_calls_are_tagged_as_sources_and_kept_on_what_was_learned(self) -> None:
        captured = [
            {"tool": "notion_notion-fetch", "input": '{"id": "page-1"}', "output": "Billing API charges monthly", "failed": False},
            {"tool": "terminal", "input": "ls", "output": "a.py", "failed": False},
        ]
        self.loop.learn(self.task, {"summary": "Document billing", "outcome": ["a page"]}, "done", captured, ["notion", "github"])
        self.assertIn('[source: mcp:notion/notion-fetch {"id": "page-1"}]', self.prompts[0])
        self.assertNotIn("terminal: ls [source", self.prompts[0])
        node = self.memory.get("service:billing-api")
        self.assertEqual(node.refs, ['mcp:notion/notion-fetch {"id": "page-1"}', f"task:{'a' * 24}"])
        self.assertEqual(node.sources, ['mcp:notion/notion-fetch {"id": "page-1"}'])

    @unittest.skipUnless(importlib.util.find_spec("pydantic"), "the tools' schemas need pydantic (in the runtime image)")
    def test_a_run_sees_sources_as_tools_it_can_call_and_writes_them_in_the_connectors_names(self) -> None:
        helpers = {helper.name: helper for helper in self.loop.memory_helpers(self.task, ["notion", "github"])}
        written = helpers["memory_write"].run({
            "type": "decision", "title": "Invoices in VND", "summary": "All invoices are in VND",
            "sources": ['mcp:notion_notion-search {"query": "currency"}'],
        })
        self.assertIn("Remembered decision:invoices-in-vnd", written)
        self.assertIn('mcp:notion/notion-search {"query": "currency"}', self.memory.get("decision:invoices-in-vnd").refs)
        found = helpers["memory_search"].run({"query": "invoices currency"})
        self.assertIn('call notion_notion-search with {"query": "currency"}', found)
        alone = {helper.name: helper for helper in self.loop.memory_helpers(self.task, [])}
        self.assertIn("isn't loaded in this work", alone["memory_search"].run({"query": "invoices"}))


class OwnerMessageTest(unittest.TestCase):
    """What the owner reads in the chat is written by the agent; the plain facts only when the model can't be reached."""

    def test_the_agent_words_it_and_the_chat_remembers_it(self) -> None:
        from types import SimpleNamespace
        from unittest import mock

        from agent_runtime.llm import Reply
        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as root:
            memory = Memory(os.path.join(root, "m.db"))
            memory.digest("console:a", "user", "Lisa, gửi thử một email nhé")
            sent: list[str] = []
            agent = SimpleNamespace(config={"name": "Lisa", "role": "SECRETARY", "tenantId": "t", "agentId": "a"}, spend_usd=0.0, provider=lambda: SimpleNamespace(type="ANTHROPIC", models=["m"]))
            loop = TaskLoop(None, None, memory, root, agent, lambda _: None)  # type: ignore[arg-type]
            loop.send = lambda to, text, thread, kind="note", to_owner=False: sent.append(text)  # type: ignore[method-assign]
            with mock.patch("agent_runtime.tasks.choose_model", return_value="m"), mock.patch("agent_runtime.tasks.complete", return_value=Reply(text="Em đã gửi thư thử rồi ạ.", model="m", cost_usd=0.01)) as wrote:
                loop.tell_owner("You sent the test email.")
            self.assertEqual(sent, ["Em đã gửi thư thử rồi ạ."])
            self.assertIn("gửi thử một email", wrote.call_args.args[4])
            self.assertEqual(memory.history("console:a")[-1], {"role": "assistant", "text": "Em đã gửi thư thử rồi ạ."})

            agent.provider = lambda: (_ for _ in ()).throw(ModelError("no key"))
            loop.tell_owner("You couldn't finish it.")
            self.assertEqual(sent[-1], "You couldn't finish it.")
            memory.db.close()


class SecretsTest(unittest.TestCase):
    def test_secrets_never_reach_what_a_run_records(self) -> None:
        from agent_runtime.inner import masked

        self.assertEqual(masked('python3 -c "login(\'lisa\', \'S3cret-pass\')" → ok S3cret-pass', ["S3cret-pass", "abc"]), "python3 -c \"login('lisa', '[secret]')\" → ok [secret]")

    def test_the_mailbox_password_goes_to_the_secret_store_and_a_changed_one_is_kept(self) -> None:
        import stat
        from types import SimpleNamespace

        from agent_runtime.main import Agent

        with tempfile.TemporaryDirectory() as root:
            card = {"sig": "card-1"}
            opened: list[str] = []
            fake = SimpleNamespace(
                platform=SimpleNamespace(call=lambda method, path: {"email": "lisa@tamidi.com", "secret": card}),
                keys=SimpleNamespace(open_json=lambda envelope, context: opened.append(context) or {"password": f"pw-{envelope['sig']}"}),
                secrets_dir=os.path.join(root, "secrets"),
                mailbox=None,
            )
            fake.write_secret = lambda name, value: Agent.write_secret(fake, name, value)  # type: ignore[attr-defined]
            Agent._mailbox(fake, "t")  # type: ignore[arg-type]
            path = os.path.join(root, "secrets", "mailbox-password")

            def read() -> str:
                with open(path, encoding="utf-8") as handle:
                    return handle.read()

            self.assertEqual(read(), "pw-card-1")
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            self.assertEqual((fake.mailbox, opened), ("lisa@tamidi.com", ["t/agent-mailbox/lisa@tamidi.com"]))

            #-- the agent changed its password (identity skill): the same card doesn't overwrite it; a new card from the owner does
            Agent.write_secret(fake, "mailbox-password", "rotated-by-lisa")  # type: ignore[arg-type]
            Agent._mailbox(fake, "t")  # type: ignore[arg-type]
            self.assertEqual(read(), "rotated-by-lisa")
            self.assertEqual(Agent.secrets(fake), ["rotated-by-lisa"])  # type: ignore[arg-type]
            card["sig"] = "card-2"
            Agent._mailbox(fake, "t")  # type: ignore[arg-type]
            self.assertEqual(read(), "pw-card-2")


class HelperToolsTest(unittest.TestCase):
    def test_every_helper_builds_as_a_tool(self) -> None:
        """A field the SDK's Action already has (kind) breaks building the tool, and with it every task of the agent."""
        from types import SimpleNamespace

        from agent_runtime.inner import _custom_tool
        from agent_runtime.tasks import TaskLoop

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "ENGINEER"}, knowledge=SimpleNamespace(writes_company=True, writes_projects=True))
        loop.project_name = lambda task: None
        loop.source_label = lambda servers: None
        helpers = loop.knowledge_helpers() + loop.memory_helpers({"id": "t1"}, []) + loop.owner_helpers()
        self.assertEqual({helper.name for helper in helpers}, {"knowledge_read", "knowledge_write", "memory_search", "memory_write", "recent_search", "ask_owner", "hand_over_browser", "reply_owner"})
        for helper in helpers:
            with self.subTest(helper.name):
                _custom_tool(helper.name, helper.description, helper.fields, helper.optional, helper.run)


class AskOwnerTest(unittest.TestCase):
    """ask_owner: the question (and a screenshot) goes to the owner's chat with an item in Need attention; the run waits
    for a new reply, uses it, closes the item and leaves the reply out of the chat loop."""

    def loop(self, replies: list[list[dict]]):
        from types import SimpleNamespace

        from agent_runtime import tasks
        from agent_runtime.tasks import TaskLoop

        calls: list[tuple[str, str, dict]] = []
        polls = iter(replies)

        def call(method: str, path: str, body: dict | None = None, **_: object):
            calls.append((method, path, body or {}))
            if path == "/agent-runtime/chat/replies":
                return {"messages": next(polls, replies[-1])}
            if path == "/agent-runtime/attention":
                return {"id": "att1"}
            if path == "/agent-runtime/chat/files":
                return {"objectKey": "chat/abcdefghijklmnopqrstuvwx", "url": "https://s3.test/put"}
            return {}

        loop = TaskLoop.__new__(TaskLoop)
        loop.platform = SimpleNamespace(call=call)
        loop.agent = SimpleNamespace(config={"agentId": "a1", "tenantId": "t1"})
        loop.answered = set()
        loop.memory = SimpleNamespace(digest=lambda *args: None)
        loop.log = lambda text: None
        sent: list[dict] = []
        loop.send = lambda to, text, thread, kind="note", to_owner=False, files=None: sent.append({"text": text, "kind": kind, "to_owner": to_owner, "files": files})
        loop.open = lambda envelope, context: envelope
        for patcher in (unittest.mock.patch.multiple(tasks, OWNER_WAIT_SECONDS=1), unittest.mock.patch.object(tasks.polling, "OWNER_ANSWER", tasks.polling.BackoffConfig((0,)))):
            patcher.start()
            self.addCleanup(patcher.stop)
        return loop, calls, sent

    def test_the_owners_new_reply_is_the_answer(self) -> None:
        old = {"id": "m0", "dedupeKey": "d0", "envelope": {"text": "earlier"}}
        new = {"id": "m1", "dedupeKey": "d1", "envelope": {"text": "x7Kp2"}}
        loop, calls, sent = self.loop([[old], [old], [old, new]])
        result = loop.owner_helpers()[0].run({"question": "Type the characters"})
        self.assertIn("x7Kp2", result)
        self.assertNotIn("earlier", result)
        self.assertEqual(sent[0]["to_owner"], True)
        self.assertEqual(loop.answered, {"m1"})
        self.assertIn(("POST", "/agent-runtime/attention", {}), calls)
        self.assertEqual(calls[-1][1], "/agent-runtime/attention/att1/close")

    def test_no_answer_in_time_is_a_blocker_for_the_owner(self) -> None:
        loop, calls, _ = self.loop([[]])
        result = loop.owner_helpers()[0].run({"question": "Pick the tiles with a bus"})
        self.assertIn("No answer", result)
        self.assertIn("never to a teammate", result)
        self.assertEqual(calls[-1][1], "/agent-runtime/attention/att1/close")

    def test_a_screenshot_goes_encrypted_and_only_images(self) -> None:
        import tempfile

        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        from agent_runtime.main import b64url

        loop, _, sent = self.loop([[], [{"id": "m1", "dedupeKey": "d1", "envelope": {"text": "1, 4, 7"}}]])
        png = b"\x89PNG\r\n\x1a\n" + b"pixels"
        put: list[bytes] = []
        with tempfile.NamedTemporaryFile(suffix=".png") as shot, tempfile.NamedTemporaryFile(suffix=".txt") as text, \
                unittest.mock.patch("agent_runtime.tasks.Platform.put_bytes", lambda url, data, *_: put.append(data)):
            shot.write(png)
            shot.flush()
            text.write(b"secret: hunter2")
            text.flush()
            refused = loop.owner_helpers()[0].run({"question": "q", "screenshot": text.name})
            self.assertIn("not a PNG or JPG", refused)
            self.assertEqual(sent, [])
            loop.owner_helpers()[0].run({"question": "Which tiles?", "screenshot": shot.name})
        file = sent[0]["files"][0]
        self.assertEqual(file["type"], "image/png")
        self.assertNotIn(b"pixels", put[0])
        self.assertEqual(AESGCM(b64url(file["key"])).decrypt(b64url(file["nonce"]), put[0], None), png)


class WhyStoppedTest(unittest.TestCase):
    def test_each_way_a_run_ends_is_named(self) -> None:
        """Not "the budget" for everything: the owner is told what actually stopped the work."""
        from agent_runtime.inner import why_stopped

        self.assertIn("spending cap", why_stopped({"error_code": "MaxBudgetReached", "status": "error", "budget_usd": 5.0}))
        self.assertIn("all of its 80 steps", why_stopped({"error_code": "MaxIterationsReached", "error_detail": "Agent reached maximum iterations limit (80).", "status": "error", "max_iterations": 80}))
        self.assertIn("stuck", why_stopped({"status": "stuck"}))
        self.assertIn("error: browser crashed", why_stopped({"status": "error", "error_code": "RuntimeError", "error_detail": "browser crashed"}))
        self.assertIn("last words were: \"I can't open Slack\"", why_stopped({"status": "finished", "last_message": "I can't open Slack"}))
        self.assertEqual(why_stopped({"status": "finished"}), "it stopped without handing in")

    def test_the_event_types_a_run_watches_import(self) -> None:
        """A wrong import there fails every task before it starts."""
        from agent_runtime.inner import event_types

        self.assertEqual(len(event_types()), 5)


class RequestInstallTest(unittest.TestCase):
    """request_install: only where the terminal isn't root; the owner approves exactly the packages asked for in Need
    attention, then the runtime installs those (and nothing else); a rejection or a question back reaches the agent."""

    def loop(self, states: list[dict]):
        from types import SimpleNamespace

        from agent_runtime import agent_user, tasks
        from agent_runtime.tasks import TaskLoop

        calls: list[tuple[str, str, dict]] = []
        polls = iter(states)

        def call(method: str, path: str, body: dict | None = None, **_: object):
            calls.append((method, path, body or {}))
            if path == "/agent-runtime/installs":
                return {"id": "att1"}
            if path == "/agent-runtime/attention/att1":
                return {"id": "att1", **next(polls, states[-1])}
            return {}

        loop = TaskLoop.__new__(TaskLoop)
        loop.platform = SimpleNamespace(call=call)
        loop.agent = SimpleNamespace(config={"agentId": "a1", "tenantId": "t1"})
        loop.memory = SimpleNamespace(digest=lambda *args: None)
        loop.log = lambda text: None
        sent: list[str] = []
        loop.send = lambda to, text, thread, kind="note", to_owner=False, files=None: sent.append(text)
        ran: list[list[str]] = []
        run = lambda command, **_: ran.append(command) or SimpleNamespace(returncode=0, stdout="", stderr="")
        for patcher in (unittest.mock.patch.multiple(tasks, OWNER_WAIT_SECONDS=1), unittest.mock.patch.object(tasks.polling, "OWNER_ANSWER", tasks.polling.BackoffConfig((0,))),
                        unittest.mock.patch.object(agent_user, "account", return_value=object()),
                        unittest.mock.patch.object(tasks.subprocess, "run", run)):
            patcher.start()
            self.addCleanup(patcher.stop)
        tool = next(helper for helper in loop.owner_helpers() if helper.name == "request_install")
        return tool, calls, sent, ran

    def test_approved_installs_exactly_those(self) -> None:
        tool, calls, sent, ran = self.loop([{"state": "OPEN"}, {"state": "APPROVED"}])
        result = tool.run({"packages": "ffmpeg, imagemagick ffmpeg", "reason": "convert the demo video"})
        self.assertIn("Installed ffmpeg imagemagick", result)
        self.assertIn(("POST", "/agent-runtime/installs", {"packages": ["ffmpeg", "imagemagick"]}), calls)
        self.assertEqual(ran, [["apt-get", "update"], ["apt-get", "install", "-y", "--no-install-recommends", "ffmpeg", "imagemagick"]])
        self.assertIn("convert the demo video", sent[0])
        self.assertNotIn("/agent-runtime/attention/att1/close", [path for _, path, _ in calls])

    def test_rejected_installs_nothing(self) -> None:
        tool, _, _, ran = self.loop([{"state": "REJECTED", "reply": "use the browser instead"}])
        result = tool.run({"packages": "ffmpeg", "reason": "video"})
        self.assertIn("declined", result)
        self.assertIn("use the browser instead", result)
        self.assertEqual(ran, [])

    def test_a_question_back_closes_the_request(self) -> None:
        tool, calls, _, ran = self.loop([{"state": "OPEN", "reply": "why not ffmpeg-static from npm?"}])
        result = tool.run({"packages": "ffmpeg", "reason": "video"})
        self.assertIn("ffmpeg-static", result)
        self.assertEqual(ran, [])
        self.assertEqual(calls[-1][1], "/agent-runtime/attention/att1/close")

    def test_no_shell_in_package_names(self) -> None:
        tool, calls, _, ran = self.loop([{"state": "APPROVED"}])
        result = tool.run({"packages": "ffmpeg;rm -rf /", "reason": "x"})
        self.assertIn("Debian package names", result)
        self.assertEqual(calls, [])
        self.assertEqual(ran, [])

    def test_not_offered_where_the_terminal_is_root(self) -> None:
        from types import SimpleNamespace

        from agent_runtime import agent_user
        from agent_runtime.tasks import TaskLoop

        loop = TaskLoop.__new__(TaskLoop)
        with unittest.mock.patch.object(agent_user, "account", return_value=None):
            self.assertNotIn("request_install", [helper.name for helper in loop.owner_helpers()])


class GivenTokenTest(unittest.TestCase):
    """A token the owner pastes is kept in the secret store; the text the models see names it instead (a task drafted
    from it never carries a secret), and connect_connector takes it by that name."""

    def test_kept_and_named(self) -> None:
        import tempfile
        from types import SimpleNamespace

        from agent_runtime import main

        with tempfile.TemporaryDirectory() as state:
            agent = SimpleNamespace(secrets_dir=os.path.join(state, "secrets"))
            agent.write_secret = lambda name, value: main.Agent.write_secret(agent, name, value)
            token = "-".join(["xoxp", "1234567890", "abcdefghijkl"])
            other = "-".join(["xoxp", "9999999999", "zyxwvutsrqpo"])
            said = main.Agent.keep_given(agent, f"Connect to Slack with {token} please, or {other}")
            self.assertNotIn(token, said)
            self.assertIn("secret store as slack-user-token]", said)
            self.assertIn("slack-user-token-2]", said)
            with open(os.path.join(state, "secrets", "slack-user-token")) as handle:
                self.assertEqual(handle.read(), token)
            #-- the same token again keeps its name
            self.assertIn("as slack-user-token]", main.Agent.keep_given(agent, token))
            self.assertEqual(main.Agent.keep_given(agent, "no token here"), "no token here")
