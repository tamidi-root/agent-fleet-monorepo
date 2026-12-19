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

    def test_a_deliverable_in_another_of_its_workspaces_is_handed_in_and_a_missing_one_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            first = Workspace(os.path.join(root, "work", "task-1"))
            first.write({"path": "src/core.py", "content": "def f(): pass"})
            work = Workspace(os.path.join(root, "work", "task-2"))
            #-- the follow-up went on in the first task's repo: named by its full path, it is collected
            full = os.path.join(first.root, "src/core.py")
            self.assertEqual(work.collect([full]), [{"name": "../task-1/src/core.py", "content": "def f(): pass"}])
            check = check_hand_in(1, [], work)
            evidence = [{"criterion": 0, "evidence": "done"}]
            self.assertIsNone(check({"evidence": evidence, "deliverables": [full]}))
            #-- named relative to this workspace, where it isn't: refused, never dropped
            refused = check({"evidence": evidence, "deliverables": ["src/core.py"]})
            self.assertIn("src/core.py", refused)
            self.assertIn(work.root, refused)
            self.assertTrue(check({"evidence": evidence, "deliverables": ["/etc/passwd"]}))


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
        #-- a gap in the task goes back as the same task; followups are only suggestions beyond it
        self.assertIn("REOPEN", check({"criteria": both("yes", "partly"), "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x", "followups": {"summary": "s"}}) or "")
        self.assertIsNone(check({"criteria": both("yes", "partly"), "verdict": "REOPEN", "feedback": "x"}))
        self.assertIn("followups", check({"criteria": both("yes", "yes"), "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x"}) or "")
        self.assertIsNone(check({"criteria": both("yes", "yes"), "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x", "followups": {"summary": "s", "outcome": ["o"]}}))
        self.assertIn("feedback", check({"criteria": both("yes", "yes"), "verdict": "ACCEPT", "feedback": " "}) or "")
        self.assertIsNone(check({"criteria": both("no", "yes"), "verdict": "REOPEN", "feedback": "fix it"}))

    def test_a_blocked_criterion_never_reopens_the_task(self) -> None:
        #-- the secretary's order said "move them to done"; the PM had no tool for it and said so. Four reopens failed the task
        check = check_review(2)
        blocked = {"criterion": 1, "met": "blocked", "note": "The tenant owner closes them in the console"}
        self.assertIn("ACCEPT_WITH_FOLLOWUPS", check({"criteria": [{"criterion": 0, "met": "yes"}, blocked], "verdict": "REOPEN", "feedback": "x"}) or "")
        self.assertIn("ACCEPT_WITH_FOLLOWUPS", check({"criteria": [{"criterion": 0, "met": "yes"}, blocked], "verdict": "ACCEPT", "feedback": "x"}) or "")
        self.assertIn("who does the blocked part", check({"criteria": [{"criterion": 0, "met": "yes"}, blocked], "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x"}) or "")
        self.assertIsNone(check({"criteria": [{"criterion": 0, "met": "yes"}, blocked], "verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "x",
                                 "followups": {"summary": "The tenant owner closes the five tasks"}}))
        #-- who can do it is named
        self.assertIn("who can do it", check({"criteria": [{"criterion": 0, "met": "yes"}, {"criterion": 1, "met": "blocked"}], "verdict": "ACCEPT_WITH_FOLLOWUPS",
                                               "feedback": "x", "followups": {"summary": "s"}}) or "")
        #-- what they can still do goes back as before
        self.assertIsNone(check({"criteria": [{"criterion": 0, "met": "no"}, blocked], "verdict": "REOPEN", "feedback": "x"}))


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
        #-- a Claude model behind a proxy: Anthropic's discount; another model there: full price
        self.assertAlmostEqual(token_cost("LITELLM", "claude-sonnet-5-5", 1000, 1000, 0, 0), 0.0003, places=7)
        self.assertAlmostEqual(token_cost("LITELLM", "gpt-4o", 1000, 1000, 0, 0), 0.0025, places=7)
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
    def test_a_teammate_profile_has_load_free_time_record_and_memory_never_skills(self) -> None:
        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as root:
            memory = Memory(os.path.join(root, "m.db"))
            memory.upsert("review", "Review of Minh: slugify", "ACCEPT; tests good", 0.9)
            memory.upsert("review", "Review of Khoa: count", "REOPEN", 0.9)
            loop = TaskLoop(None, None, memory, root, None, print)  # type: ignore[arg-type]
            text = loop.profile({
                "id": "m1", "name": "Minh", "role": "ENGINEER", "skills": ["task-protocol", "backend"],
                "workload": {"ready": 1, "inProgress": 1, "waiting": 0, "inReview": 0, "nextDeadline": 1796083200000, "freeAt": 4102444800000},
                "record": {"done": 3, "firstTime": 2, "reopens": 1, "failed": 0, "onTime": 2, "late": 1},
            })
            self.assertNotIn("backend", text)
            self.assertIn("free about 2100-01-01", text)
            self.assertIn("1 in progress, 1 queued", text)
            self.assertIn("on time 2/3", text)
            self.assertIn("Review of Minh", text)
            self.assertNotIn("Khoa", text)
            memory.db.close()


class AvailabilityTest(unittest.TestCase):
    NOW = 1796083200000  # 2026-12-01

    def engineer(self, name: str, **load) -> dict:
        return {"id": name.lower(), "name": name, "role": "ENGINEER", "workload": {"ready": 0, "inProgress": 0, "waiting": 0, "inReview": 0, **load}}

    def test_free_engineers_come_first_longest_idle_first_then_soonest_free(self) -> None:
        from agent_runtime.tasks import DAY_MS, by_availability, free_text

        busy_late = self.engineer("Khoa", inProgress=1, freeAt=self.NOW + 3 * DAY_MS)
        busy_soon = self.engineer("Lan", ready=1, freeAt=self.NOW + DAY_MS)
        free_recent = self.engineer("Minh", inReview=1, lastGivenAt=self.NOW - 1000)
        free_long = self.engineer("Hoa", lastGivenAt=self.NOW - 9000)
        undated = self.engineer("Tuan", waiting=1)

        order = by_availability([busy_late, undated, free_recent, busy_soon, free_long], now=self.NOW)
        self.assertEqual([m["name"] for m, _ in order], ["Hoa", "Minh", "Lan", "Khoa", "Tuan"])
        self.assertEqual([free_text(when) for _, when in order], ["free now", "free now", "free about 2026-12-02", "free about 2026-12-04", "busy, finish not estimated"])

    def test_parts_noted_in_the_run_count_on_their_engineer(self) -> None:
        from agent_runtime.tasks import DAY_MS, by_availability

        minh = self.engineer("Minh")
        lan = self.engineer("Lan", inProgress=1, freeAt=self.NOW + DAY_MS)
        order = by_availability([minh, lan], [{"to": "minh", "days": 2}], now=self.NOW)
        self.assertEqual([(m["name"], when) for m, when in order], [("Lan", (1, self.NOW + DAY_MS)), ("Minh", (1, self.NOW + 2 * DAY_MS))])
        order = by_availability([minh, lan], [{"to": "lan", "days": 1}], now=self.NOW)
        self.assertEqual([(m["name"], when) for m, when in order], [("Minh", (0, 0)), ("Lan", (1, self.NOW + 2 * DAY_MS))])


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
        self.assertIn('call_tool notion_notion-search with {"query": "currency"}', found)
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

    def test_what_the_chat_already_says_is_not_said_again(self) -> None:
        from types import SimpleNamespace
        from unittest import mock

        from agent_runtime.llm import Reply
        from agent_runtime.memory import Memory
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as root:
            memory = Memory(os.path.join(root, "m.db"))
            memory.digest("console:a", "assistant", "Got it: Eli writes the package and I review it.")
            sent: list[str] = []
            agent = SimpleNamespace(config={"name": "Pam", "role": "PROJECT_MANAGER", "tenantId": "t", "agentId": "a"}, spend_usd=0.0, provider=lambda: SimpleNamespace(type="ANTHROPIC", models=["m"]))
            loop = TaskLoop(None, None, memory, root, agent, lambda _: None)  # type: ignore[arg-type]
            loop.send = lambda to, text, thread, kind="note", to_owner=False: sent.append(text)  # type: ignore[method-assign]
            with mock.patch("agent_runtime.tasks.choose_model", return_value="m"), mock.patch("agent_runtime.tasks.complete", return_value=Reply(text="NO_REPLY", model="m", cost_usd=0.01)) as wrote:
                loop.tell_owner("You took on the owner's request and gave it to Eli.")
            self.assertEqual(sent, [])
            self.assertIn("NO_REPLY", wrote.call_args.args[2])
            memory.db.close()


class SaveScreenshotTest(unittest.TestCase):
    """save_screenshot: the browser's latest screenshot kept in the workspace as evidence/<name>.png, several per test."""

    def setUp(self) -> None:
        from agent_runtime.tasks import screenshot_helper

        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.work = Workspace(os.path.join(self.dir.name, "w"))
        self.latest = os.path.join(self.dir.name, "screens", "latest")
        self.helper = screenshot_helper(self.work)

    def shoot(self, data: bytes) -> None:
        os.makedirs(os.path.dirname(self.latest), exist_ok=True)
        with open(self.latest, "wb") as handle:
            handle.write(data)

    def test_the_latest_screenshot_kept_under_its_name(self) -> None:
        #-- the run fills the latest screenshot in: the model never names a path
        self.assertEqual((self.helper.screenshot_arg, set(self.helper.fields), set(self.helper.optional)), ("latest", {"name"}, set()))
        self.shoot(b"\x89PNG\r\n\x1a\nfirst")
        self.assertIn("evidence/staging-login-works.png", self.helper.run({"name": "staging login works", "latest": self.latest}))
        self.shoot(b"\x89PNG\r\n\x1a\nsecond")
        self.helper.run({"name": "prod-home.png", "latest": self.latest})
        with open(self.work.path("evidence/staging-login-works.png"), "rb") as handle:
            self.assertTrue(handle.read().endswith(b"first"))
        self.assertTrue(os.path.exists(self.work.path("evidence/prod-home.png")))
        self.shoot(b"\xff\xd8\xffjpeg")
        self.assertIn("evidence/prod-cart.jpg", self.helper.run({"name": "prod-cart", "latest": self.latest}))

    def test_the_same_image_is_never_saved_under_another_name(self) -> None:
        #-- Nathan saved the ERP dashboard as staging-production-work-orders, -steps and -purchasing: one image, three claims
        self.shoot(b"\x89PNG\r\n\x1a\ndashboard")
        self.assertIn("Saved", self.helper.run({"name": "staging-dashboard", "latest": self.latest}))
        said = self.helper.run({"name": "staging-production-work-orders", "latest": self.latest})
        self.assertIn("Not saved", said)
        self.assertIn("evidence/staging-dashboard.png", said)
        self.assertFalse(os.path.exists(self.work.path("evidence/staging-production-work-orders.png")))
        #-- saved again under its own name: kept (a retake of the same page)
        self.assertIn("Saved", self.helper.run({"name": "staging-dashboard", "latest": self.latest}))
        self.shoot(b"\x89PNG\r\n\x1a\nwork orders page")
        self.assertIn("Saved", self.helper.run({"name": "staging-production-work-orders", "latest": self.latest}))

    def test_a_release_review_accepts_only_with_its_own_part_proven(self) -> None:
        from agent_runtime.tasks import check_release_review

        os.makedirs(self.work.path("evidence"), exist_ok=True)
        for name, data in (("evidence/a.png", b"\x89PNG\r\n\x1a\nsame"), ("evidence/b.png", b"\x89PNG\r\n\x1a\nsame"), ("evidence/c.png", b"\x89PNG\r\n\x1a\nother")):
            with open(self.work.path(name), "wb") as handle:
                handle.write(data)
        captured = [{"tool": "repo_create_pull_request", "input": '{"title": "Enable production menu"}', "output": "PR 534", "failed": False}]
        check = check_release_review(2, 3, captured, self.work)
        review = {"criteria": [{"criterion": 0, "met": "yes"}, {"criterion": 1, "met": "yes"}], "feedback": "Good.", "verdict": "ACCEPT"}
        self.assertIn("release_evidence", check(review) or "")
        #-- what it says it did needs its proof: a call it made, a screenshot it saved
        self.assertIn("no repo_merge call", check({**review, "release_evidence": [{"criterion": 1, "evidence": "Merged 56136a3", "tool": "repo_merge", "call": "534"}]}) or "")
        self.assertIn("own task's criteria", check({**review, "release_evidence": [{"criterion": 7, "evidence": "PR", "tool": "repo_create_pull_request", "call": "Enable"}]}) or "")
        #-- one image can't prove two pages
        same = [{"criterion": 2, "evidence": "Work orders on staging", "screenshot": "evidence/a.png"}, {"criterion": 2, "evidence": "Steps on staging", "screenshot": "evidence/b.png"}]
        self.assertIn("same image", check({**review, "release_evidence": same}) or "")
        proven = [{"criterion": 1, "evidence": "PR 534 opened", "tool": "repo_create_pull_request", "call": "Enable production"},
                  {"criterion": 2, "evidence": "Work orders on staging", "screenshot": "evidence/a.png"}, {"criterion": 2, "evidence": "Steps on staging", "screenshot": "evidence/c.png"}]
        self.assertIsNone(check({**review, "release_evidence": proven}))
        #-- a reopen needs none
        self.assertIsNone(check({**review, "verdict": "REOPEN", "criteria": [{"criterion": 0, "met": "no"}, {"criterion": 1, "met": "yes"}]}))

    def test_no_screenshot_yet_and_bad_names(self) -> None:
        self.assertIn("No screenshot yet", self.helper.run({"name": "staging"}))
        self.shoot(b"\x89PNG\r\n\x1a\nx")
        for name in ("", "../../etc/x", "a/b", ".hidden", "x" * 81, "staging..login"):
            self.assertIn("Not saved", self.helper.run({"name": name, "latest": self.latest}), name)
        self.assertFalse(os.path.exists(self.work.path("evidence")))


class CheckJobToolsTest(unittest.TestCase):
    """set_check_job and cancel_job in task work: a job on the agent itself, tied to the task, at most every 15 minutes."""

    def setUp(self) -> None:
        from types import SimpleNamespace

        from agent_runtime.jobs import Schedule
        from agent_runtime.tasks import TaskLoop

        self.calls = []
        rows = [{"id": "j1", "cron": "0 9 * * *", "timezone": "UTC", "giver": {"userId": "u1"}, "content": {}, "createdAt": 1}]

        def call(method, path, body=None):
            self.calls.append((method, path, body))
            if method == "GET":
                return {"version": len(rows), "jobs": list(rows)}
            if method == "POST":
                rows.append({**body, "id": "j9", "enabled": True, "createdAt": 1, "expiresAt": 86_400_001})
                return rows[-1]
            return {}

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "role": "PROJECT_MANAGER"}, schedule=Schedule(call, lambda _: None))
        loop.keys = unittest.mock.Mock()
        loop.keys.seal_json.side_effect = lambda value, context: {"sealed": value, "context": context}
        loop.log = lambda _: None
        self.loop = loop
        self.tools = {helper.name: helper for helper in loop.check_job_helpers({"id": "t1", "projectId": "p1"})}

    def test_set_on_itself_for_the_task(self) -> None:
        what = "Task t1: watch the release of acme/shop PR 12 (merge abc123), run 99. Finished: acceptance-test staging, report to the owner."
        self.assertIn("Set (job j9)", self.tools["set_check_job"].run({"every_minutes": 15, "what": what}))
        method, path, body = self.calls[-1]
        self.assertEqual((method, path, body["cron"], body["timezone"], body["giver"], body["taskId"]), ("POST", "/agent-runtime/jobs", "*/15 * * * *", "UTC", {"agentId": "pm"}, "t1"))
        self.assertEqual(body["content"], {"sealed": {"what": what, "task": "t1", "project": "p1"}, "context": "agent-job:t:pm"})
        self.assertIn("j9", self.loop.agent.schedule.jobs)

    def test_not_more_often_than_every_15_minutes(self) -> None:
        self.assertIn("at least 15", self.tools["set_check_job"].run({"every_minutes": 5, "what": "x"}))
        self.assertIn("everything a run needs", self.tools["set_check_job"].run({"every_minutes": 30, "what": " "}))
        self.assertEqual([call for call in self.calls if call[0] == "POST"], [])

    def test_cancels_only_its_own_jobs(self) -> None:
        self.tools["set_check_job"].run({"every_minutes": 20, "what": "check"})
        self.assertIn("Not cancelled", self.tools["cancel_job"].run({"id": "j1"}))
        self.assertIn("Cancelled job j9", self.tools["cancel_job"].run({"id": "j9"}))
        self.assertEqual(self.calls[-1][:2], ("DELETE", "/agent-runtime/jobs/j9"))

    def test_offered_in_task_work_only_with_a_schedule_and_a_task(self) -> None:
        from types import SimpleNamespace

        self.assertEqual(self.loop.check_job_helpers({}), [])
        self.loop.agent = SimpleNamespace(config={})
        self.assertEqual(self.loop.check_job_helpers({"id": "t1"}), [])


class CommandGuardTest(unittest.TestCase):
    """The terminal's git guard as task work builds it: an engineer or a PM is kept to its projects' picked repositories."""

    def loop(self, role: str, offered: list | None = None):
        from types import SimpleNamespace

        from agent_runtime.connectors import Connectors, Offered
        from agent_runtime.tasks import TaskLoop

        connectors = Connectors(tempfile.mkdtemp(), lambda _: None)
        self.addCleanup(lambda: __import__("shutil").rmtree(connectors.state_dir, ignore_errors=True))
        repos = [{"key": "repositories", "git": True, "scopeArgs": {}}]
        connectors.offered = offered if offered is not None else [
            Offered(id="g", ref="r", name="GitHub", kind="GITHUB", access="GIT", auth="SHARED", details={"organization": "acme"}, pickers=repos,
                    projects=[{"projectId": "p1", "settings": {"picks": {"repositories": [{"id": "Acme/Shop", "name": "Acme/Shop"}]}}},
                              {"projectId": "p9", "settings": {"picks": {"repositories": [{"id": "acme/payroll", "name": "acme/payroll"}]}}}]),
            Offered(id="a", ref="r2", name="Azure", kind="AZURE_DEVOPS", access="GIT", auth="SHARED", details={"organization": "acme"}, pickers=repos,
                    projects=[{"projectId": "p1", "settings": {"picks": {"repositories": [{"id": "fin/billing", "name": "fin/billing"}]}}}]),
        ]
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": role, "projects": [{"id": "p1", "name": "Shop"}]}, connectors=connectors)
        return loop

    def test_an_engineer_and_a_pm_use_only_their_projects_picked_repositories(self) -> None:
        for role in ("ENGINEER", "PROJECT_MANAGER"):
            guard = self.loop(role).command_guard()
            self.assertIsNone(guard("git clone git@github.com:acme/shop.git", "/work"))
            self.assertIsNone(guard("git clone https://github.com/ACME/shop", "/work"))
            self.assertIsNone(guard("git clone git@ssh.dev.azure.com:v3/acme/fin/billing", "/work"))
            self.assertIsNone(guard("git clone https://dev.azure.com/acme/fin/_git/billing", "/work"))
            #-- picked on a project the agent isn't on, or in another organization
            self.assertIn("isn't a repository of your projects", guard("git clone git@github.com:acme/payroll.git", "/work") or "")
            self.assertIsNotNone(guard("git clone git@ssh.dev.azure.com:v3/other/fin/billing", "/work"))

    def test_nothing_picked_refuses_every_code_host_repository(self) -> None:
        from agent_runtime.connectors import Offered

        offered = [Offered(id="g", ref="r", name="GitHub", kind="GITHUB", access="GIT", auth="SHARED", details={}, pickers=[{"key": "repositories", "git": True}],
                           projects=[{"projectId": "p1", "settings": None}])]
        guard = self.loop("ENGINEER", offered).command_guard()
        self.assertIn("none picked yet", guard("git clone git@github.com:acme/shop.git", "/work") or "")
        #-- no code host on its projects: no repository rule
        self.assertIsNone(self.loop("ENGINEER", []).command_guard()("git clone git@github.com:acme/shop.git", "/work"))

    def test_force_and_delete_for_every_role(self) -> None:
        guard = self.loop("SECRETARY").command_guard()
        self.assertIsNone(guard("git clone git@github.com:acme/payroll.git", "/work"))
        self.assertIn("force push", guard("git push -f", "/work") or "")
        self.assertIn("never delete a branch", guard("git push origin :feature", "/work") or "")


class SecretsTest(unittest.TestCase):
    def test_secrets_never_reach_what_a_run_records(self) -> None:
        from agent_runtime.inner import masked

        self.assertEqual(masked('python3 -c "login(\'lisa\', \'S3cret-pass\')" → ok S3cret-pass', ["S3cret-pass", "abc"]), "python3 -c \"login('lisa', '[secret]')\" → ok [secret]")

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
                _custom_tool(helper.name, helper.fields, helper.optional)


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

        self.assertIn("monthly budget ran out", why_stopped({"error_code": "MaxBudgetReached", "status": "error", "budget_usd": 5.0}))
        self.assertIn("all of its 80 steps", why_stopped({"error_code": "MaxIterationsReached", "error_detail": "Agent reached maximum iterations limit (80).", "status": "error", "max_iterations": 80}))
        #-- what it was doing goes to the giver, so the rest can be given again
        self.assertIn("last words were: \"Reading the scanner\"", why_stopped({"error_code": "MaxIterationsReached", "error_detail": "limit", "max_iterations": 80,
                                                                              "last_message": "Reading the scanner"}))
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
    from it never carries a secret), and the work takes it from the store by that name."""

    def test_kept_and_named(self) -> None:
        import tempfile
        from types import SimpleNamespace

        from agent_runtime import main

        with tempfile.TemporaryDirectory() as state:
            agent = SimpleNamespace(secrets_dir=os.path.join(state, "secrets"))
            agent.write_secret = lambda name, value: main.Agent.write_secret(agent, name, value)
            agent.keep_secret = lambda value, name=None: main.Agent.keep_secret(agent, value, name)
            token = "ghp_" + "a1" * 18
            other = "ghp_" + "z9" * 18
            said = main.Agent.keep_given(agent, f"Connect to GitHub with {token} please, or {other}")
            self.assertNotIn(token, said)
            self.assertIn("secret store as github-token]", said)
            self.assertIn("github-token-2]", said)
            with open(os.path.join(state, "secrets", "github-token")) as handle:
                self.assertEqual(handle.read(), token)
            #-- the same token again keeps its name
            self.assertIn("as github-token]", main.Agent.keep_given(agent, token))
            self.assertEqual(main.Agent.keep_given(agent, "no token here"), "no token here")
