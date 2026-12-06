import base64
import json
import os
import tempfile
import unittest

from agent_runtime.fleet import KeySocketError
from agent_runtime.knowledge import Knowledge, knowledge_context
from agent_runtime.memory import Memory

PROJECT = "a" * 24
OTHER = "b" * 24


def sealed(value, context: str) -> dict:
    return {"context": context, "body": base64.b64encode(json.dumps(value).encode()).decode()}


class FakeKeys:
    def open_json(self, envelope: dict, context: str, writers=None):
        if envelope["context"] != context:
            raise KeySocketError("wrong context")
        return json.loads(base64.b64decode(envelope["body"]))


class FakePlatform:
    def __init__(self, items: list[dict], writes_company: bool = True, writes_projects: list[str] | None = None) -> None:
        self.items = items
        self.writes_company = writes_company
        self.writes_projects = writes_projects if writes_projects is not None else [PROJECT]
        self.calls: list[tuple[str, str, dict | None]] = []

    def call(self, method: str, path: str, body=None, **_):
        self.calls.append((method, path, body))
        if path == "/agent-runtime/projects":
            return {"projects": [{
                "id": PROJECT, "name": "Billing revamp", "status": "ACTIVE", "goal": sealed("Rebuild billing in Go", f"t/project/{PROJECT}/goal"),
                "pm": {"id": "p1", "name": "Nam"}, "members": [{"name": "Nam", "role": "PROJECT_MANAGER"}, {"name": "Minh", "role": "ENGINEER"}],
                "connectors": [{"name": "GitHub", "kind": "GITHUB"}],
            }]}
        if path == "/agent-runtime/knowledge" and method == "GET":
            return {"items": self.items, "writesCompany": self.writes_company, "writesProjects": self.writes_projects}
        if path == "/agent-runtime/knowledge" and method == "POST":
            return {"id": "c" * 24}
        if path.startswith("/agent-runtime/knowledge/") and method == "PUT":
            return {"id": path.rsplit("/", 1)[1]}
        raise AssertionError(path)


def item(item_id: str, name: str, detail: str, project_id: str | None = None, kind: str = "GUIDELINE") -> dict:
    return {"id": item_id, **({"projectId": project_id} if project_id else {}), "kind": kind, "content": sealed({"name": name, "detail": detail}, knowledge_context("t", project_id, kind)), "updatedAt": 1}


class KnowledgeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "m.db"))
        self.knowledge = Knowledge(self.dir.name, self.memory, lambda _: None)

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def test_projects_become_memory_with_their_sources_knowledge_doesnt_and_the_prompt_lists_both(self) -> None:
        platform = FakePlatform([item("d" * 24, "Coding guidelines", "Go, gofmt, tests first", PROJECT), item("e" * 24, "Office hours", "9-18 ICT, Mon-Fri")])
        self.knowledge.sync(platform, FakeKeys(), "t", [])
        project = self.memory.get(f"project:{PROJECT}:billing-revamp")
        self.assertEqual(project.summary, "Rebuild billing in Go")
        self.assertEqual(project.refs, [f"project:{PROJECT}"])
        self.assertIn("Nam (project manager)", project.attrs["team"])
        #-- knowledge goes to the shared layers by extraction (docs/shared-memory-plan.md), never whole into the agent's own memory
        self.assertIsNone(self.memory.get(f"document:{PROJECT}:coding-guidelines"))
        self.assertIsNone(self.memory.get("document:office-hours"))
        described = self.knowledge.describe()
        self.assertIn("Billing revamp (active): Rebuild billing in Go. Team: Nam (project manager), Minh (engineer). Connectors: GitHub.", described)
        self.assertIn("- the company: Office hours", described)
        #-- what the secretary is asked about is found by search
        self.assertIn(f"project:{PROJECT}:billing-revamp", [node.id for node in self.memory.search("which projects does the company have? billing")])

    def test_an_earlier_runtimes_document_entry_is_left_and_the_copy_survives_a_restart(self) -> None:
        #-- written by a runtime before shared memory: left as it is (no migration), even when its item is removed
        self.memory.upsert("document", "Coding guidelines", "Go", refs=[f"knowledge:{'d' * 24}"], scope="project", project_id=PROJECT)
        self.knowledge.sync(FakePlatform([item("d" * 24, "Coding guidelines", "Go", PROJECT)]), FakeKeys(), "t", [])
        self.knowledge.sync(FakePlatform([]), FakeKeys(), "t", [])
        self.assertEqual(self.memory.get(f"document:{PROJECT}:coding-guidelines").status, "active")
        again = Knowledge(self.dir.name, self.memory, lambda _: None)
        self.assertEqual([p["name"] for p in again.projects], ["Billing revamp"])

    def test_the_upgrade_ties_older_entries_to_their_projects_once(self) -> None:
        self.knowledge.sync(FakePlatform([]), FakeKeys(), "t", [])
        self.memory.upsert("decision", "Use Go", "for billing", attrs={"project": "Billing revamp"})
        self.memory.upsert("lesson", "Small PRs", "review faster", refs=["task:" + "f" * 24])
        self.memory.upsert("lesson", "Ask early", "saves days")
        self.knowledge.task_project = lambda task_id: PROJECT if task_id == "f" * 24 else None
        self.assertEqual(self.knowledge.upgrade_memory(), 2)
        self.assertEqual(self.memory.get("decision:use-go").project_id, PROJECT)
        self.assertEqual(self.memory.get("lesson:small-prs").project_id, PROJECT)
        self.assertEqual(self.memory.get("lesson:ask-early").project_id, "")
        self.assertEqual(self.knowledge.upgrade_memory(), 0)

    def test_writing_seals_for_its_readers_updates_by_name_and_respects_who_may_write(self) -> None:
        platform = FakePlatform([item("d" * 24, "Coding guidelines", "Go", PROJECT)])
        self.knowledge.sync(platform, FakeKeys(), "t", [])
        sealed_for: list[tuple[str, list[str]]] = []

        def seal(value, context, readers):
            sealed_for.append((context, readers))
            return {"sealed": value}

        self.assertEqual(self.knowledge.write(platform, seal, "t", ["s", "p1"], "Billing revamp", "guideline", "Coding guidelines", "Go 1.23"), "Updated Coding guidelines in Billing revamp's knowledge. It is processed into the project's memory shortly (list_knowledge shows where it is).")
        self.assertEqual(platform.calls[-1][:2], ("PUT", f"/agent-runtime/knowledge/{'d' * 24}"))
        self.assertEqual(sealed_for[-1], (f"t/project/{PROJECT}/knowledge/GUIDELINE", ["s", "p1"]))
        self.assertTrue(self.knowledge.write(platform, seal, "t", ["all"], "company", "REFERENCE", "Office hours", "9-18").startswith("Added"))
        self.assertEqual(platform.calls[-1][2]["kind"], "REFERENCE")
        self.assertNotIn("projectId", platform.calls[-1][2])
        self.assertIn("no project named Nope", self.knowledge.write(platform, seal, "t", [], "Nope", "GUIDELINE", "x", "y"))
        self.assertIn("the kind is one of", self.knowledge.write(platform, seal, "t", [], "company", "MEMO", "x", "y"))

        pm = FakePlatform([], writes_company=False, writes_projects=[])
        self.knowledge.sync(pm, FakeKeys(), "t", [])
        self.assertIn("only the secretary writes company knowledge", self.knowledge.write(pm, seal, "t", [], "company", "GUIDELINE", "x", "y"))
        self.assertIn("only the secretary and Billing revamp's PM", self.knowledge.write(pm, seal, "t", [], "Billing revamp", "GUIDELINE", "x", "y"))


if __name__ == "__main__":
    unittest.main()
