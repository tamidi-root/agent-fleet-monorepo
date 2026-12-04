import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime.memory import Memory
from agent_runtime.tasks import TaskLoop, without_work_log


class TaskNotesTest(unittest.TestCase):
    """Memory keeps a pointer per task (feature, project, task id), never what the task did: that is the task board's."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.loop = TaskLoop.__new__(TaskLoop)
        self.loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "eng", "role": "ENGINEER"})
        self.loop.memory = self.memory
        self.loop.log = lambda _: None
        self.loop.project_name = lambda task: {"p1": "prochain"}.get(task.get("projectId"))

    def test_a_finished_task_is_one_line_pointing_to_it(self) -> None:
        node = self.memory.get(self.loop.note_task({"id": "6b12", "projectId": "p1", "tags": ["lark-sign-in"]}, "I did"))
        self.assertEqual(node.summary, "I did a task on lark-sign-in in prochain (task 6b12).")
        self.assertEqual((node.attrs["task_id"], node.attrs["features"], node.attrs["project"]), ("6b12", "lark-sign-in", "prochain"))
        #-- handed in again (after a reopen): still the one entry
        self.loop.note_task({"id": "6b12", "projectId": "p1", "tags": ["lark-sign-in"]}, "I did")
        self.assertEqual(len([n for _, n in self.memory._active("type = 'task_outcome'")]), 1)

    def test_what_a_task_did_is_never_learned_as_memory(self) -> None:
        found = {"nodes": [{"type": "task_outcome", "title": "Write lark_callback.py", "summary": "12 unit tests pass; criterion 2 waits"},
                           {"type": "procedure", "title": "Lark OAuth callback", "summary": "the code comes to localhost:3000/callback; state must match"}],
                 "edges": [{"from": "task_outcome:Write lark_callback.py", "rel": "about", "to": "procedure:Lark OAuth callback"},
                           {"from": "procedure:Lark OAuth callback", "rel": "part_of", "to": "project:prochain"}]}
        kept = without_work_log(found)
        self.assertEqual([n["type"] for n in kept["nodes"]], ["procedure"])
        self.assertEqual([e["to"] for e in kept["edges"]], ["project:prochain"])

    def test_the_old_detailed_entries_are_retired_once(self) -> None:
        self.memory.upsert("task_outcome", "Write lark_callback.py", "Handed in lark_callback.py; 12 unit tests pass", 0.8, "task")
        self.loop.note_task({"id": "6b12", "projectId": "p1", "tags": []}, "I did")
        self.assertEqual(self.memory.retire_work_log(), 1)
        self.assertEqual([n.title for _, n in self.memory._active("type = 'task_outcome'")], ["Task 6b12"])
        self.memory.upsert("task_outcome", "Something else", "details", 0.8, "task")
        self.assertEqual(self.memory.retire_work_log(), 0)

    def test_a_message_from_an_agent_stays_in_the_conversation(self) -> None:
        self.loop.open = mock.Mock(return_value={"kind": "note", "text": "Peter's item was reopened 3 times"})
        self.loop.name_of = lambda agent: "Steve"
        with mock.patch("agent_runtime.tasks.relay_context", return_value=None):
            self.loop.handle_message({"fromAgentId": "pm", "threadKey": "t", "dedupeKey": "d", "envelope": {}})
        self.assertEqual(self.memory._active("type = 'task_outcome'"), [])
        self.assertIn("reopened 3 times", self.memory.history("t")[-1]["text"])



class GeneralLessonTest(TaskNotesTest):
    """A review keeps only the general lesson in its feedback, never the feedback on that piece of work."""

    def keep(self, answer: dict, project_id: str = "p1") -> str | None:
        self.loop.agent.ask = mock.Mock(return_value=answer)
        self.loop.project_terms = lambda project_id: ["prochain"]
        return self.loop.keep_general_lesson("Criterion 2 isn't evidenced: report_check.py's diff is only in the text. Cite the command output.",
                                             "Steve gave on a piece of work (REOPEN)", project_id, "task:6b1295da3d97905bb6250225")

    def test_the_general_lesson_is_kept_without_the_works_details(self) -> None:
        node = self.memory.get(self.keep({"title": "Evidence is recorded output", "lesson": "Back every claim in a hand-in with a recorded command's output, not prose."}))
        self.assertEqual((node.type, node.title, node.project_id), ("lesson", "Evidence is recorded output", ""))
        self.assertNotIn("report_check", node.summary)
        self.assertIn("task:6b1295da3d97905bb6250225", node.refs)

    def test_feedback_about_only_that_work_keeps_nothing(self) -> None:
        self.assertIsNone(self.keep({"lesson": ""}))
        self.assertEqual(self.memory._active("type = 'lesson'"), [])

    def test_a_lesson_that_names_the_project_is_dropped(self) -> None:
        self.assertIsNone(self.keep({"title": "prochain reports", "lesson": "In prochain, statuses come from the task records."}))

    def test_without_the_model_nothing_is_kept(self) -> None:
        from agent_runtime.llm import ModelError

        self.loop.agent.ask = mock.Mock(side_effect=ModelError("This month's budget is spent"))
        self.assertIsNone(self.loop.keep_general_lesson("Cite the output.", "from Steve", "p1", "task:6b12"))


if __name__ == "__main__":
    unittest.main()
