import os
import tempfile
import time
import unittest
from types import SimpleNamespace

from agent_runtime import ontology
from agent_runtime.learning import extract
from agent_runtime.memory import Memory, Node

DAY_MS = 86400_000


def node(type: str, idle_days: float, **attrs) -> Node:
    stamp = int(time.time() * 1000 - idle_days * DAY_MS)
    return Node(id=f"{type}:x", type=type, title="x", summary="", confidence=0.8, updated_at=stamp, attrs=attrs)


class ProfilesTest(unittest.TestCase):
    def test_every_profile_names_known_types_only(self) -> None:
        for profile in [*ontology.PROFILES.values(), ontology.DEFAULT]:
            for kind in profile.types | profile.pinned | profile.protected | profile.near:
                self.assertIn(kind, ontology.NODE_TYPES, f"{profile.role}: {kind}")
        self.assertLessEqual(ontology.ENTITY_TYPES, ontology.NODE_TYPES)
        self.assertLessEqual(ontology.SHARED, ontology.NODE_TYPES)

    def test_each_role_is_offered_its_own_types(self) -> None:
        secretary = ontology.prompt_types("SECRETARY")
        engineer = ontology.prompt_types("ENGINEER")
        for kind in ("meeting", "account", "routine", "follow_up", "commitment", "organization", "person"):
            self.assertIn(f"{kind} (", secretary)
        self.assertNotIn("repository (", secretary)
        self.assertIn("repository (", engineer)
        self.assertNotIn("meeting (", engineer)
        self.assertIn("estimate (", ontology.prompt_types("PROJECT_MANAGER"))
        #-- an unknown role keeps every type
        self.assertIn("repository (", ontology.prompt_types(None))

    def test_the_extraction_prompt_follows_the_role(self) -> None:
        seen = {}

        def ask(system, prompt, tokens):
            seen["system"] = system
            return {}

        extract(ask, "Lisa", "SECRETARY", "text", [])
        self.assertIn("Lisa, an AI secretary", seen["system"])
        self.assertNotIn("software company", seen["system"])
        self.assertIn("commitment (", seen["system"])
        self.assertIn("owed_to", seen["system"])


class FadingTest(unittest.TestCase):
    def test_an_open_promise_stays_a_kept_one_fades_within_weeks(self) -> None:
        secretary = ontology.profile("SECRETARY")
        self.assertEqual(node("commitment", 200, status="open").strength(secretary), 0.8)
        self.assertLess(node("commitment", 40, status="kept").strength(secretary), 0.4)

    def test_a_past_meeting_fades_sooner_than_a_lesson(self) -> None:
        engineer = ontology.profile("ENGINEER")
        self.assertLess(node("meeting", 20).strength(engineer), 0.8)
        self.assertEqual(node("lesson", 20).strength(engineer), 0.8)

    def test_what_is_protected_depends_on_the_role(self) -> None:
        self.assertTrue(node("organization", 400).protected(ontology.profile("SECRETARY")))
        self.assertFalse(node("organization", 400).protected(ontology.profile("ENGINEER")))
        self.assertTrue(node("risk", 400, status="open").protected(ontology.profile("PROJECT_MANAGER")))
        self.assertFalse(node("risk", 400, status="closed").protected(ontology.profile("PROJECT_MANAGER")))


class StorageTest(unittest.TestCase):
    def test_any_type_is_stored_and_found_whatever_the_role(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            memory = Memory(os.path.join(folder, "memory.db"))
            memory.profile = ontology.profile("SECRETARY")
            self.assertTrue(memory.upsert("repository", "billing", "The billing repo", 0.8, "test"))
            self.assertTrue(memory.upsert("meeting", "Kickoff with Prochain", "Monday 10:00 with Alex", 0.8, "test"))
            self.assertTrue(memory.relate("person:alex", "attends", "meeting:kickoff-with-prochain", 0.8, "test") is not None)
            found = [hit.type for hit in memory.search("billing repo", limit=5)]
            self.assertIn("repository", found)


class MemoryWriteTest(unittest.TestCase):
    def test_memory_write_takes_the_roles_types(self) -> None:
        from agent_runtime.tasks import TaskLoop

        with tempfile.TemporaryDirectory() as folder:
            memory = Memory(os.path.join(folder, "memory.db"))
            loop = TaskLoop.__new__(TaskLoop)
            loop.agent = SimpleNamespace(config={"role": "SECRETARY"})
            loop.memory = memory
            loop.project_name = lambda task: None
            loop.source_label = lambda servers: None
            loop.source_named = lambda ref, servers: ref
            write = next(helper for helper in loop.memory_helpers({"id": "t1"}, []) if helper.name == "memory_write")
            self.assertIn("follow_up", write.fields["type"][1])
            self.assertNotIn("repository", write.fields["type"][1])
            self.assertIn("Remembered", write.run({"type": "commitment", "title": "Report to Alex", "summary": "By Friday"}))
            self.assertIn("Not written", write.run({"type": "repository", "title": "billing", "summary": "x"}))


if __name__ == "__main__":
    unittest.main()
