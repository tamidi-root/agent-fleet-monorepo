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


if __name__ == "__main__":
    unittest.main()
