import base64
import io
import json
import os
import tempfile
import time
import unittest
import zipfile

from test_memory_layers import FakeKeys as LayerKeys
from test_memory_layers import FakePlatform as LayerPlatform

from agent_runtime import knowledge_files
from agent_runtime.knowledge import Knowledge, knowledge_context
from agent_runtime.knowledge_files import Unreadable
from agent_runtime.llm import ModelError
from agent_runtime.memory import Memory
from agent_runtime.memory_layers import Layers
from agent_runtime.platform import PlatformError

T = "t1"
P = "p" * 24
ITEM = "c" * 24


def sealed(value, context: str) -> dict:
    return {"context": context, "body": base64.b64encode(json.dumps(value).encode()).decode()}


class Keys(LayerKeys):
    def open_json(self, envelope: dict, context: str, writers=None):
        from agent_runtime.fleet import KeySocketError

        if envelope.get("context") != context:
            raise KeySocketError("wrong context")
        return json.loads(base64.b64decode(envelope["body"]))


class Platform(LayerPlatform):
    """The layers (test_memory_layers) and the knowledge endpoints: claims, commits and failures as the platform keeps them."""

    def __init__(self, who: str, shared: dict) -> None:
        super().__init__(who, shared)
        self.items: dict[str, dict] = shared.setdefault("items", {})
        self.failed: list[tuple[str, str]] = []
        self.refuse_commit = False

    def call(self, method: str, path: str, body=None, **kw):
        if path == "/agent-runtime/projects":
            return {"projects": [{"id": P, "name": "Billing", "status": "ACTIVE"}]}
        if path == "/agent-runtime/knowledge" and method == "GET":
            return {"items": [{**item, "process": item["processing"]["state"] in ("PENDING", "REMOVING")} for item in self.items.values()],
                    "writesCompany": False, "writesProjects": [P], "limits": {"KNOWLEDGE_TEXT_MAX_BYTES": 100}}
        if path == "/agent-runtime/knowledge/files":
            return {"objectKey": "files/abcdefghijklmnopqrstuvwx", "url": json.dumps(["knowledge", "files/abcdefghijklmnopqrstuvwx"])}
        if path.startswith("/agent-runtime/knowledge/"):
            item_id, action = path.split("/")[3], path.split("/")[-1]
            item = self.items[item_id]
            if body and "version" in body and body["version"] != item["processing"]["version"]:
                raise PlatformError(412, "MEMORY_MANIFEST_CHANGED", "changed")
            if action == "claim":
                item["claimed"] = True
                return {"version": body["version"], "claimedUntil": 1, "textUrl": json.dumps(["knowledge", f"{item_id}/v{body['version']}.txt"]),
                        **({"fileUrl": json.dumps(["knowledge", item["fileKey"]])} if item.get("fileKey") else {})}
            if action == "renew":
                return {"version": body["version"]}
            if action == "commit":
                if self.refuse_commit:
                    raise PlatformError(412, "MEMORY_MANIFEST_CHANGED", "the claim is gone")
                seq = super().call("POST", "/agent-runtime/memory-layers/ops", {"projectId": item.get("projectId"), "data": body["data"]})["seq"]
                if item["processing"]["state"] == "REMOVING":
                    del self.items[item_id]
                else:
                    item["processing"] = {**item["processing"], "state": "PROCESSED", "processedVersion": body["version"], "processedLayer": item.get("projectId") or "company"}
                return {"seq": seq}
            if action == "fail":
                self.failed.append((body["failure"], body.get("limit", "")))
                item["processing"]["state"] = "FAILED"
                return {"version": body["version"]}
            if action == "text-url":
                return {"version": item["processing"]["processedVersion"], "url": json.dumps(["knowledge", f"{item_id}/v{item['processing']['processedVersion']}.txt"])}
        if path == "/agent-runtime/knowledge" and method == "POST":
            self.saved = body
            return {"id": "n" * 24}
        return super().call(method, path, body, **kw)


def add(platform: Platform, detail: str, version: int = 1, project_id: str | None = P, updated: int = 1) -> None:
    platform.items[ITEM] = {
        "id": ITEM, **({"projectId": project_id} if project_id else {}), "kind": "REFERENCE", "updatedAt": updated,
        "content": sealed({"name": "Engineering handbook", "detail": detail}, knowledge_context(T, project_id, "REFERENCE")),
        "processing": {"version": version, "state": "PENDING", **({"processedVersion": version - 1, "processedLayer": project_id or "company"} if version > 1 else {})},
    }


def answer(*nodes: dict, edges: list | None = None):
    asked: list[str] = []

    def ask(system: str, prompt: str, max_tokens: int) -> dict:
        asked.append(system)
        return {"nodes": list(nodes), "edges": edges or []}

    ask.asked = asked  # type: ignore[attr-defined]
    return ask


RULE = {"type": "convention", "title": "Tests first", "summary": "Every bug fix comes with a failing test first.", "standing": True}
REPO = {"type": "repository", "title": "billing-api", "summary": "github.com/acme/billing-api"}


class ProcessingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.state: dict = {"layers": {}, "objects": {}}
        self.platform = Platform("pm", self.state)
        self.keys = Keys()
        self.layers = Layers(self.dir.name, self.platform, self.keys, lambda _: None)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.memory.layers = self.layers
        self.knowledge = Knowledge(self.dir.name, self.memory, lambda _: None)
        self.layers.sync(T, lambda ids: [{"agentId": agent} for agent in ids], [])

    def tearDown(self) -> None:
        self.dir.cleanup()

    def process(self, ask) -> str | None:
        self.knowledge.sync(self.platform, self.keys, T, [])
        return self.knowledge.process_next(self.platform, self.keys, self.layers, ask, "Nam", "PROJECT_MANAGER", T, [])

    def store(self) -> Memory:
        return self.layers.store(f"project:{P}")

    def test_an_item_becomes_one_batch_of_entries_a_pointer_and_its_kept_text(self) -> None:
        add(self.platform, "# Engineering handbook\nEvery bug fix comes with a failing test first.\nThe API is billing-api.")
        ask = answer(RULE, REPO, {"type": "self_rule", "title": "Mine", "summary": "never"}, edges=[{"from": "convention:Tests first", "rel": "about", "to": "repository:billing-api"}])
        self.assertEqual(self.process(ask), ITEM)
        self.assertIn('"standing": true', ask.asked[0].replace("false", "true"))
        self.assertEqual(self.state["layers"][P]["seq"], 1)
        store = self.store()
        rule = store.get("convention:tests-first")
        self.assertEqual((rule.attrs.get("standing"), f"knowledge:{ITEM}" in rule.refs), ("yes", True))
        pointer = store.get("document:engineering-handbook")
        self.assertEqual(pointer.summary, "Engineering handbook")
        self.assertIsNone(store.get("self_rule:mine"))
        self.assertIn(("documented_in", "document:engineering-handbook"), [(rel, other.id) for _, rel, other in store.neighbours("repository:billing-api")])
        self.assertEqual(self.platform.items[ITEM]["processing"]["state"], "PROCESSED")
        self.knowledge.sync(self.platform, self.keys, T, [])
        kept = self.knowledge.kept_text(self.platform, self.layers, {**self.knowledge.find("Engineering handbook"), "processedVersion": 1})
        self.assertIn("failing test first", kept)
        self.assertNotIn(b"failing", self.state["objects"][("knowledge", f"{ITEM}/v1.txt")])

    def test_a_changed_item_replaces_its_entries_in_one_commit(self) -> None:
        add(self.platform, "v1")
        self.process(answer(RULE, REPO))
        add(self.platform, "v2", version=2)
        self.process(answer(REPO))
        self.assertEqual(self.state["layers"][P]["seq"], 2)
        self.assertEqual(self.store().get("convention:tests-first").status, "retired")
        self.assertEqual(self.store().get("repository:billing-api").status, "active")

    def test_a_removed_item_retires_its_entries_then_goes(self) -> None:
        add(self.platform, "v1")
        self.process(answer(RULE))
        self.platform.items[ITEM]["processing"] = {"version": 2, "state": "REMOVING", "processedVersion": 1, "processedLayer": P}
        self.process(answer())
        self.assertNotIn(ITEM, self.platform.items)
        self.assertEqual(self.store().get("convention:tests-first").status, "retired")

    def test_a_failure_before_the_commit_writes_nothing_and_reports_why(self) -> None:
        add(self.platform, "text")

        def down(system, prompt, max_tokens):
            raise ModelError("no credit")

        self.process(down)
        self.assertEqual(self.platform.failed, [("MODEL_UNAVAILABLE", "")])
        self.assertEqual(self.state["layers"][P].get("seq", 0), 0)
        self.assertEqual(self.store().count(), 0)

    def test_nothing_worth_remembering_is_a_failure(self) -> None:
        add(self.platform, "hello")
        self.process(answer({"type": "self_rule", "title": "x", "summary": "y"}))
        self.assertEqual(self.platform.failed, [("NOTHING_EXTRACTED", "")])

    def test_a_commit_the_platform_refuses_leaves_nothing_on_the_copy(self) -> None:
        add(self.platform, "text")
        self.platform.refuse_commit = True
        self.process(answer(RULE))
        self.assertEqual(self.platform.failed, [])
        self.assertEqual(self.store().count(), 0)
        self.assertEqual(self.store().db.execute("select count(*) from ops where flushed = 0").fetchone()[0], 0)

    def test_an_item_is_processed_only_after_a_quiet_while(self) -> None:
        add(self.platform, "text", updated=int(time.time() * 1000))
        self.assertIsNone(self.process(answer(RULE)))

    def test_a_file_too_large_for_its_type_fails_with_the_limit(self) -> None:
        key, nonce = os.urandom(32), os.urandom(12)
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        data = b"x" * 200
        self.state["objects"][("knowledge", "files/abcdefghijklmnopqrstuvwx")] = AESGCM(key).encrypt(nonce, data, None)
        add(self.platform, "")
        self.platform.items[ITEM]["content"] = sealed({"name": "Notes", "file": {"name": "notes.txt", "type": "text/plain", "size": 200, "objectKey": "files/abcdefghijklmnopqrstuvwx",
                                                                                "key": base64.urlsafe_b64encode(key).decode().rstrip("="), "nonce": base64.urlsafe_b64encode(nonce).decode().rstrip("=")}},
                                                      knowledge_context(T, P, "REFERENCE"))
        self.platform.items[ITEM]["fileKey"] = "files/abcdefghijklmnopqrstuvwx"
        self.process(answer(RULE))
        self.assertEqual(self.platform.failed, [("TOO_LARGE", "KNOWLEDGE_TEXT_MAX_BYTES")])

    def test_an_attachment_is_stored_encrypted_as_an_item(self) -> None:
        self.knowledge.sync(self.platform, self.keys, T, [])
        said = self.knowledge.write(self.platform, lambda value, context, readers: sealed(value, context), T, ["pm"], "Billing", "", "Runbook", "", ("runbook.md", "text/markdown", b"# Deploy\nmake deploy"))
        self.assertTrue(said.startswith("Added Runbook"))
        content = json.loads(base64.b64decode(self.platform.saved["content"]["body"]))
        self.assertEqual((content["file"]["objectKey"], self.platform.saved["file"]["group"]), ("files/abcdefghijklmnopqrstuvwx", "TEXT"))
        self.assertNotIn(b"make deploy", self.state["objects"][("knowledge", "files/abcdefghijklmnopqrstuvwx")])
        refused = self.knowledge.write(self.platform, lambda value, context, readers: sealed(value, context), T, ["pm"], "Billing", "", "Big", "", ("big.md", "text/markdown", b"x" * 500))
        self.assertIn("KNOWLEDGE_TEXT_MAX_BYTES", refused)


def xlsx(rows: int, columns: int) -> bytes:
    def letters(number: int) -> str:
        out = ""
        while number:
            number, rest = divmod(number - 1, 26)
            out = chr(65 + rest) + out
        return out

    cells = "".join(f'<row r="{row}">' + "".join(f'<c r="{letters(column)}{row}"><v>1</v></c>' for column in range(1, columns + 1)) + "</row>" for row in range(1, rows + 1))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr("xl/worksheets/sheet1.xml", f"<worksheet><sheetData>{cells}</sheetData></worksheet>")
    return buffer.getvalue()


class FilesTest(unittest.TestCase):
    def test_text_files_are_read_as_they_are(self) -> None:
        self.assertEqual(knowledge_files.to_text("a.csv", b"name,role\nLan,QA\n"), "name,role\nLan,QA\n")

    def test_limits_are_checked_before_reading(self) -> None:
        limits = knowledge_files.limits_of({"KNOWLEDGE_XLSX_MAX_ROWS": 10, "KNOWLEDGE_XLSX_MAX_COLUMNS": 5})
        self.assertEqual(knowledge_files.sheet_size(xlsx(3, 28)), (3, 28))
        for data, limit in ((xlsx(11, 2), "KNOWLEDGE_XLSX_MAX_ROWS"), (xlsx(2, 6), "KNOWLEDGE_XLSX_MAX_COLUMNS")):
            with self.assertRaises(Unreadable) as raised:
                knowledge_files.check("sheet.xlsx", data, limits)
            self.assertEqual((raised.exception.code, raised.exception.limit), ("TOO_LARGE", limit))
        self.assertEqual(knowledge_files.check("sheet.xlsx", xlsx(10, 5), limits), "XLSX")

    def test_each_failure_has_its_code(self) -> None:
        for name, data, code in (("a.exe", b"x", "UNSUPPORTED_TYPE"), ("a.txt", b"  \n", "NO_TEXT"), ("a.docx", knowledge_files.OLE + b"rest", "PASSWORD_PROTECTED"),
                                 ("a.xlsx", b"not a zip", "UNREADABLE_FILE")):
            with self.assertRaises(Unreadable) as raised:
                knowledge_files.to_text(name, data)
            self.assertEqual(raised.exception.code, code, name)

    @unittest.skipUnless(__import__("importlib").util.find_spec("docling"), "Docling is in the runtime image only")
    def test_docling_reads_a_word_document_offline(self) -> None:
        from docx import Document  # docling brings python-docx

        buffer = io.BytesIO()
        document = Document()
        document.add_heading("Deploy", 1)
        document.add_paragraph("Run make deploy from main.")
        document.save(buffer)
        self.assertIn("make deploy", knowledge_files.to_text("deploy.docx", buffer.getvalue()))


if __name__ == "__main__":
    unittest.main()


class StandingTest(unittest.TestCase):
    def test_standing_rules_come_from_the_layers_the_work_reaches_within_budget(self) -> None:
        from test_memory_layers import LayersCase

        case = LayersCase()
        case.setUp()
        try:
            _, sec, _ = case.agent("sec")
            sec.write(None, lambda store: [store.upsert("convention", f"Company rule {n}", "x" * 100, attrs={"standing": "yes"}, scope="company") for n in range(3)])
            sec.write(P, lambda store: [store.upsert("convention", f"Project rule {n}", "y" * 100, attrs={"standing": "yes"}, scope="project") for n in range(10)])
            sec.write(P, lambda store: store.upsert("convention", "Just a fact", "z", scope="project"))
            memory, _, _ = case.agent("eng")
            rules = memory.standing("project rule", project=P)
            self.assertEqual(len(rules.splitlines()), 8)
            self.assertNotIn("Just a fact", rules)
            self.assertLessEqual(len(rules), 1300 + 200)
            general = memory.standing("rule", project="")
            self.assertTrue(general.splitlines() and all("Company rule" in line for line in general.splitlines()))
        finally:
            case.tearDown()
