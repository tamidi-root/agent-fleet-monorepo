import io
import os
import tempfile
import unittest
import zipfile

from agent_runtime.llm import Provider, choose_model
from agent_runtime.model_adapters import xlsx_text as _xlsx_text
from agent_runtime.main import provider_context, relay_context
from agent_runtime.memory import Memory, memory_context


class ModelChoiceTest(unittest.TestCase):
    def test_small_for_extraction_balanced_for_replies_within_the_allowed_models(self) -> None:
        anthropic = Provider("ANTHROPIC", ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])
        self.assertEqual(choose_model(anthropic, "extract"), "claude-haiku-5-5")
        self.assertEqual(choose_model(anthropic, "reply"), "claude-sonnet-5-5")
        self.assertEqual(choose_model(anthropic, "reason"), "claude-opus-5-5")
        self.assertEqual(choose_model(Provider("ANTHROPIC", ["claude-opus-5-5"]), "extract"), "claude-opus-5-5")


class ContextTest(unittest.TestCase):
    def test_contexts_match_the_typescript_ones(self) -> None:
        self.assertEqual(relay_context("t", "console:a", "k"), "t/relay/console:a/k")
        self.assertEqual(provider_context("t", "ANTHROPIC"), "t/ai-provider/ANTHROPIC")
        self.assertEqual(memory_context("t", "a", "ops/1.jsonl"), "t/agent/a/memory/ops/1.jsonl")


class MemoryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def test_typed_nodes_dedupe_by_type_and_title_and_are_found_by_keywords(self) -> None:
        self.assertIsNotNone(self.memory.upsert("preference", "Owner prefers short status updates", "Bullet points, no more than five lines", 0.9))
        self.assertIsNotNone(self.memory.upsert("preference", "Owner prefers short status updates", "Five lines at most", 0.6))
        self.assertIsNone(self.memory.upsert("gossip", "x", "y"))
        self.assertEqual(self.memory.count(), 1)
        found = self.memory.search("how should I write the status update?")
        self.assertEqual([node.title for node in found], ["Owner prefers short status updates"])
        self.assertEqual(found[0].summary, "Five lines at most")
        self.assertEqual(found[0].confidence, 0.9)
        pending = self.memory.db.execute("select count(*) from ops where flushed = 0").fetchone()[0]
        self.assertEqual(pending, 2)

    def test_history_is_per_thread_oldest_first(self) -> None:
        self.memory.digest("console:a", "user", "hi")
        self.memory.digest("console:a", "assistant", "hello")
        self.memory.digest("other", "user", "elsewhere")
        self.assertEqual(self.memory.history("console:a"), [{"role": "user", "text": "hi"}, {"role": "assistant", "text": "hello"}])


class SpreadsheetTest(unittest.TestCase):
    def test_xlsx_cells_with_shared_strings(self) -> None:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("xl/sharedStrings.xml", "<sst><si><t>Name</t></si><si><t>Lan</t></si></sst>")
            archive.writestr("xl/worksheets/sheet1.xml", '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>42</v></c></row><row><c t="s"><v>1</v></c></row></sheetData></worksheet>')
        self.assertEqual(_xlsx_text(buffer.getvalue()), "Name\t42\nLan")


if __name__ == "__main__":
    unittest.main()


class CompanySkillTest(unittest.TestCase):
    def test_a_company_skill_is_opened_through_the_key_socket_and_retried_until_readable(self) -> None:
        from types import SimpleNamespace

        from agent_runtime.fleet import KeySocketError
        from agent_runtime.main import Agent

        readable = {"now": False}

        def open_json(envelope, context):
            if not readable["now"]:
                raise KeySocketError("Not addressed to this key")
            self.assertEqual(context, "t/skill/t-review-abc123/2")
            return {"instructions": "Review every PR within a day."}

        skills = [
            {"skillId": "task-protocol", "version": 3, "name": "Task protocol", "required": True, "instructions": "platform text"},
            {"skillId": "t-review-abc123", "version": 2, "name": "Code review", "required": False, "content": {"sealed": True}},
        ]
        fake = SimpleNamespace(platform=SimpleNamespace(call=lambda method, path: {"skills": skills}), keys=SimpleNamespace(open_json=open_json), skills_pending=False)
        loaded = Agent._skills(fake, "t")  # type: ignore[arg-type]
        self.assertTrue(fake.skills_pending)
        self.assertNotIn("instructions", loaded[1])
        self.assertNotIn("content", loaded[1])
        readable["now"] = True
        loaded = Agent._skills(fake, "t")  # type: ignore[arg-type]
        self.assertFalse(fake.skills_pending)
        self.assertEqual([skill.get("instructions") for skill in loaded], ["platform text", "Review every PR within a day."])
