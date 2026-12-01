import os
import tempfile
import unittest

from agent_runtime.llm import ModelError, parse_json
from agent_runtime.tasks import Workspace, check_task_content, event_context, task_context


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
            self.assertIn("exit 0\n1", work.bash({"command": "python3 pkg/a.py"}))
            with self.assertRaises(ValueError):
                work.write({"path": "../escape.txt", "content": "x"})
            self.assertEqual(work.collect(["pkg/a.py", "missing.txt"]), [{"name": "pkg/a.py", "content": "print(1)"}])
            self.assertEqual(work.put_files([{"name": "b.md", "content": "hi"}], "parts/1-minh"), ["parts/1-minh/b.md"])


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
