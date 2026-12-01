import importlib.util
import os
import tempfile
import unittest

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
