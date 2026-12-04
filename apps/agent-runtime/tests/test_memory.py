import base64
import hashlib
import importlib.util
import json
import math
import os
import re
import sqlite3
import tempfile
import unittest

from agent_runtime.embedding import Embedder
from agent_runtime.fleet import KeySocketError
from agent_runtime.learning import remember
from agent_runtime.memory import COMPACT_EVERY_OPS, Memory, MemoryLocked, memory_context, now_ms
from agent_runtime.platform import PlatformError

HAS_VEC = importlib.util.find_spec("sqlite_vec") is not None


class FakeStorage:
    """The agent's folder in the company's storage, with the manifest's compare-and-swap."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.manifest: dict | None = None
        self.key_id: str | None = None
        self.etag = 0


class FakePlatform:
    PAGE = 2  # small pages, so listing follows `truncated`

    def __init__(self, storage: FakeStorage, model: str = "none", dim: int = 0) -> None:
        self.storage, self.model, self.dim = storage, model, dim

    def call(self, method: str, path: str, body=None, **_):
        if path == "/agent-runtime/memory/upload-url":
            return {"url": f"put:{body['key']}"}
        if path == "/agent-runtime/memory/download-url":
            if body["key"] not in self.storage.objects:
                raise PlatformError(404, "NOT_FOUND", body["key"])
            return {"url": f"get:{body['key']}"}
        if path == "/agent-runtime/memory/list":
            keys = sorted(key for key in self.storage.objects if key.startswith(body["prefix"]) and key > (body.get("after") or ""))
            return {"items": [{"key": key, "size": len(self.storage.objects[key])} for key in keys[: self.PAGE]], "truncated": len(keys) > self.PAGE}
        if path == "/agent-runtime/memory/manifest" and method == "GET":
            return {"manifest": self.storage.manifest, "etag": str(self.storage.etag)} if self.storage.manifest else {}
        if path == "/agent-runtime/memory/manifest" and method == "PUT":
            if (body.get("ifMatch") or None) != (str(self.storage.etag) if self.storage.manifest else None):
                raise PlatformError(412, "PRECONDITION_FAILED", "changed")
            if body["manifest"]["embedModel"] != self.model or body["manifest"]["embedDim"] != self.dim:
                raise PlatformError(400, "BAD_USER_INPUT", "model")
            self.storage.manifest = body["manifest"]
            self.storage.key_id = body.get("keyId")
            self.storage.etag += 1
            return {"manifest": self.storage.manifest, "etag": str(self.storage.etag)}
        raise AssertionError(path)

    def put_bytes(self, url: str, data: bytes) -> None:
        self.storage.objects[url[4:]] = data

    def get_bytes(self, url: str) -> bytes:
        return self.storage.objects[url[4:]]


class FakeKeys:
    """Seals for the company key and this agent's key; opens only what was sealed (or handed over) to its key."""

    def __init__(self, key_id: str) -> None:
        self.key_id = key_id

    def seal(self, plaintext: bytes, context: str, recipients=None) -> dict:
        return {"context": context, "readers": ["company", self.key_id], "body": base64.b64encode(plaintext).decode()}

    def open(self, envelope: dict, context: str, writers=None) -> bytes:
        if envelope["context"] != context:
            raise KeySocketError("wrong context")
        if self.key_id not in envelope["readers"]:
            raise KeySocketError("No wrap for this reader")
        return base64.b64decode(envelope["body"])


def hand_over(storage: FakeStorage, key_id: str) -> None:
    """What the owner's console does after Give computer: the new key becomes a reader of every memory object."""
    for key, data in storage.objects.items():
        envelope = json.loads(data)
        envelope["readers"].append(key_id)
        storage.objects[key] = json.dumps(envelope).encode()


class WordEmbedder(Embedder):
    """Deterministic vectors: hashed words, so texts that share words are close."""

    model, dim = "test-words", 64

    def embed(self, texts, query=False):
        out = []
        for text in texts:
            vector = [0.0] * self.dim
            for word in re.findall(r"\w{3,}", text.lower()):
                if word in ("passage", "query"):
                    continue
                vector[int(hashlib.sha1(word.encode()).hexdigest(), 16) % self.dim] += 1.0
            norm = math.sqrt(sum(value * value for value in vector)) or 1.0
            out.append([value / norm for value in vector])
        return out


class MemoryCase(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.opened: list[Memory] = []

    def tearDown(self) -> None:
        for memory in self.opened:
            memory.db.close()
        self.dir.cleanup()

    def memory(self, name: str = "memory.db", restored: bool = True) -> Memory:
        memory = Memory(os.path.join(self.dir.name, name))
        if restored:
            memory.set_meta("restored", "1")
            memory.db.commit()
        self.opened.append(memory)
        return memory


class StoreTest(MemoryCase):
    def test_nodes_merge_by_type_and_title_or_natural_key_and_keep_no_secrets(self) -> None:
        memory = self.memory()
        first = memory.upsert("person", "Lan Nguyen", "Product owner", 0.8, "chat", attrs={"email": "lan@acme.vn"})
        self.assertEqual(first, "person:lan-nguyen")
        #-- the same email under another name is the same person
        self.assertEqual(memory.upsert("person", "Lan", "Owns the roadmap", 0.6, "chat", attrs={"email": "lan@acme.vn", "timezone": "Asia/Ho_Chi_Minh"}), first)
        node = memory.get(first)
        self.assertEqual(node.summary, "Owns the roadmap")
        self.assertEqual(node.confidence, 0.8)
        self.assertEqual(node.attrs, {"email": "lan@acme.vn", "timezone": "Asia/Ho_Chi_Minh"})
        self.assertIsNone(memory.upsert("gossip", "x", "y"))
        secret = memory.upsert("service", "Billing API", "Deploy with token: ghp_abcdefghijklmnopqrstuvwxyz1234 from CI")
        self.assertNotIn("ghp_", memory.get(secret).summary)
        self.assertEqual(memory.count(), 2)

    def test_saying_the_same_again_writes_no_op(self) -> None:
        memory = self.memory()
        memory.upsert("convention", "PRs under 400 lines", "Keep pull requests small", 0.8)
        before = memory.pending()
        memory.upsert("convention", "PRs under 400 lines", "Keep pull requests small", 0.7)
        self.assertEqual(memory.pending(), before)

    def test_relations_are_typed_and_render_with_the_nodes(self) -> None:
        memory = self.memory()
        minh = memory.upsert("agent", "Minh", "Engineer")
        billing = memory.upsert("service", "Billing API", "Charges customers monthly")
        self.assertTrue(memory.relate(minh, "owns", billing, 0.9))
        self.assertFalse(memory.relate(minh, "likes", billing))
        self.assertFalse(memory.relate(minh, "owns", "service:nothing"))
        self.assertEqual([(d, r, n.id) for d, r, n in memory.neighbours(billing)], [("in", "owns", minh)])
        self.assertIn("Minh owns this", memory.render([memory.get(billing)]))
        self.assertIn("owns → Billing API", memory.render([memory.get(minh)]))

    def test_full_text_search_takes_prefixes_and_vietnamese_without_diacritics(self) -> None:
        memory = self.memory()
        memory.upsert("preference", "Owner prefers short status updates", "Bullet points, five lines at most", 0.9)
        memory.upsert("service", "Dịch vụ thanh toán", "Minh phụ trách dịch vụ thanh toán", 0.8)
        memory.upsert("lesson", "Run migrations first", "Deploys fail without them")
        self.assertEqual(memory.search("how should I write the status update?")[0].type, "preference")
        self.assertEqual(memory.search("thanh toan")[0].type, "service")
        self.assertEqual([n.type for n in memory.search("deploys migrations", types=["lesson"])], ["lesson"])
        self.assertEqual(memory.search("nothing like this"), [])
        self.assertGreater(memory.get("preference:owner-prefers-short-status-updates").uses, 0)

    def test_the_working_set_brings_what_hits_link_to(self) -> None:
        memory = self.memory()
        decision = memory.upsert("decision", "Use Postgres for billing", "Chosen for transactions")
        project = memory.upsert("project", "Billing revamp", "Q3 project")
        lan = memory.upsert("person", "Lan", "Product owner")
        memory.relate(decision, "decided_in", project)
        memory.relate(lan, "works_on", project)
        ids = [node.id for node in memory.working_set("which database for billing?")]
        self.assertEqual(ids[0], decision)
        self.assertIn(project, ids)

    def test_retired_and_merged_nodes_leave_search_and_old_names_resolve(self) -> None:
        memory = self.memory()
        old = memory.upsert("service", "Billing", "The billing service")
        new = memory.upsert("service", "Billing API", "Charges customers")
        minh = memory.upsert("agent", "Minh", "Engineer")
        memory.relate(minh, "owns", old)
        memory.merge(new, old)
        self.assertEqual(memory.get(old).status, "retired")
        #-- its wording waits for the next re-summary
        self.assertEqual(json.loads(memory.db.execute("select notes from nodes where id = ?", (new,)).fetchone()[0]), ["Billing: The billing service"])
        self.assertEqual(memory.resolve("service", "Billing"), new)
        self.assertEqual([n.id for _, _, n in memory.neighbours(new)], [minh])
        self.assertNotIn(old, [n.id for n in memory.search("billing service")])

    def test_ops_replayed_elsewhere_build_the_same_memory(self) -> None:
        memory = self.memory()
        a = memory.upsert("decision", "Ship weekly", "Every Friday", attrs={"decided_by": "Lan"})
        b = memory.upsert("decision", "Ship daily", "Every evening")
        memory.relate(b, "supersedes", a)
        memory.add_ref(b, "knowledge/release-policy.md")
        memory.retire(a, "superseded")
        other = self.memory("other.db")
        for (op,) in memory.db.execute("select op from ops order by seq").fetchall():
            other._apply(json.loads(op))

        def shape(m):
            state = m.export(1, 0)
            return [{k: v for k, v in node.items() if k not in ("uses", "lastUsed")} for node in state["nodes"]], state["edges"]

        self.assertEqual(shape(other), shape(memory))

    def test_a_first_runtime_database_is_rebuilt_keeping_its_unflushed_ops(self) -> None:
        path = os.path.join(self.dir.name, "legacy.db")
        db = sqlite3.connect(path)
        db.executescript(
            "create table nodes (id text primary key, type text, title text, summary text, attrs text, refs text, confidence real, source text, updated_at integer, uses integer default 0);"
            "create table ops (seq integer primary key autoincrement, op text, flushed integer default 0);"
        )
        db.execute("insert into nodes values ('lesson:x', 'lesson', 'x', 'y', '{}', '[]', 0.7, 'chat', 1, 0)")
        db.execute("insert into ops (op, flushed) values (?, 0)", (json.dumps({"op": "upsert_node", "id": "lesson:x", "type": "lesson", "title": "x", "summary": "y", "confidence": 0.7, "source": "chat", "refs": [], "at": 1}),))
        db.commit()
        db.close()
        memory = Memory(path)
        self.opened.append(memory)
        self.assertFalse(memory.restored)
        self.assertEqual(memory.count(), 0)
        memory.restore(FakePlatform(FakeStorage()), FakeKeys("k1"), "t", "a")
        self.assertEqual(memory.get("lesson:x").summary, "y")


class StorageTest(MemoryCase):
    def test_flush_snapshot_and_restore_on_a_new_computer(self) -> None:
        storage = FakeStorage()
        platform = FakePlatform(storage)
        first = self.memory("first.db")
        minh = first.upsert("agent", "Minh", "Engineer")
        billing = first.upsert("service", "Billing API", "Charges customers")
        first.relate(minh, "owns", billing)
        self.assertEqual(first.flush(platform, FakeKeys("k1"), "t", "a"), 3)
        self.assertEqual(storage.manifest["opsAfter"], 0)
        key = first.snapshot(platform, FakeKeys("k1"), "t", "a")
        self.assertEqual(key, "snapshots/v1.json")
        self.assertEqual((storage.manifest["snapshot"], storage.manifest["opsAfter"], storage.manifest["nodes"]), (key, 3, 2))
        self.assertEqual(first.pending(), 0)
        first.upsert("lesson", "Billing deploys need migrations", "Run them first")
        first.flush(platform, FakeKeys("k1"), "t", "a")
        self.assertIn("ops/4.jsonl", storage.objects)
        #-- sealed under each object's own context
        self.assertEqual(json.loads(storage.objects["ops/4.jsonl"])["context"], memory_context("t", "a", "ops/4.jsonl"))

        #-- the next computer: a new key, nothing local but one write made before the restore
        second = self.memory("second.db", restored=False)
        second.upsert("preference", "Lan wants Vietnamese reports", "Reports in Vietnamese")
        self.assertEqual(second.flush(platform, FakeKeys("k2"), "t", "a"), 0)
        with self.assertRaises(MemoryLocked):
            second.restore(platform, FakeKeys("k2"), "t", "a")
        self.assertFalse(second.restored)
        self.assertIsNotNone(second.get("preference:lan-wants-vietnamese-reports"))

        hand_over(storage, "k2")
        self.assertEqual(second.restore(platform, FakeKeys("k2"), "t", "a"), 4)
        self.assertEqual([n.id for _, _, n in second.neighbours(billing)], [minh])
        self.assertIsNotNone(second.get("lesson:billing-deploys-need-migrations"))
        #-- its own write is numbered after everything stored, so no file is overwritten
        self.assertEqual(second.flush(platform, FakeKeys("k2"), "t", "a"), 1)
        self.assertIn("ops/5.jsonl", storage.objects)
        self.assertEqual(storage.manifest["nodes"], 4)
        self.assertEqual(second.snapshot(platform, FakeKeys("k2"), "t", "a"), "snapshots/v2.json")

    def test_once_handed_over_a_damaged_object_is_skipped_and_the_agent_names_its_key(self) -> None:
        storage = FakeStorage()
        platform = FakePlatform(storage)
        first = self.memory("first.db")
        first.upsert("term", "MRR", "Monthly recurring revenue")
        first.flush(platform, FakeKeys("k1"), "t", "a")
        first.upsert("term", "ARR", "Annual recurring revenue")
        first.flush(platform, FakeKeys("k1"), "t", "a")
        self.assertIsNone(storage.key_id)  # an agent that didn't restore never vouches for its key
        hand_over(storage, "k2")
        damaged = json.loads(storage.objects["ops/1.jsonl"])
        damaged["readers"] = ["company"]
        storage.objects["ops/1.jsonl"] = json.dumps(damaged).encode()

        second = self.memory("second.db", restored=False)
        second.key_id = "k2"
        with self.assertRaises(MemoryLocked):
            second.restore(platform, FakeKeys("k2"), "t", "a")
        self.assertEqual(second.restore(platform, FakeKeys("k2"), "t", "a", handed_over=True), 1)
        self.assertIsNotNone(second.get("term:arr"))
        second.upsert("term", "CAC", "Customer acquisition cost")
        second.flush(platform, FakeKeys("k2"), "t", "a")
        self.assertEqual(storage.key_id, "k2")

    def test_restore_with_no_snapshot_replays_every_op_file_in_order(self) -> None:
        storage = FakeStorage()
        platform = FakePlatform(storage)
        first = self.memory("first.db")
        for index in range(12):
            first.upsert("lesson", f"Lesson {index}", f"Learned {index}")
            first.flush(platform, FakeKeys("k1"), "t", "a")
        first.upsert("lesson", "Lesson 3", "Learned again")
        first.flush(platform, FakeKeys("k1"), "t", "a")
        second = self.memory("second.db", restored=False)
        self.assertEqual(second.restore(platform, FakeKeys("k1"), "t", "a"), 12)
        #-- nothing local, but 13 stored ops and no snapshot: compaction is due (and makes the first snapshot)
        self.assertEqual(second.ops_since_snapshot(), 13)
        self.assertTrue(second.compaction_due())
        #-- ops/13 sorts before ops/2 by name: replay goes by number
        self.assertEqual(second.get("lesson:lesson-3").summary, "Learned again")

    def test_the_manifest_is_a_conditional_write(self) -> None:
        storage = FakeStorage()
        platform = FakePlatform(storage)
        memory = self.memory()
        memory.upsert("term", "MRR", "Monthly recurring revenue")
        memory.flush(platform, FakeKeys("k1"), "t", "a")
        storage.etag += 5  # written elsewhere in between
        memory.upsert("term", "ARR", "Annual recurring revenue")
        memory.flush(platform, FakeKeys("k1"), "t", "a")  # reads it again and retries
        self.assertEqual(storage.manifest["nodes"], 2)


class CompactionTest(MemoryCase):
    def test_superseded_claims_close_and_contradictions_become_questions(self) -> None:
        memory = self.memory()
        weekly = memory.upsert("decision", "Ship weekly", "Every Friday")
        daily = memory.upsert("decision", "Ship daily", "Every evening")
        memory.relate(daily, "supersedes", weekly)
        tabs = memory.upsert("convention", "Indent with tabs", "Tabs in Go code")
        spaces = memory.upsert("convention", "Indent with spaces", "Spaces everywhere")
        memory.relate(tabs, "contradicts", spaces)
        stats = memory.compact()
        self.assertEqual((stats["superseded"], stats["conflicts"]), (1, 1))
        self.assertEqual(memory.get(weekly).status, "superseded")
        self.assertIn("valid_to", memory.get(weekly).attrs)
        self.assertNotIn(weekly, [n.id for n in memory.search("ship weekly friday")])
        self.assertIn(weekly, [n.id for n in memory.search("ship weekly friday", closed=True)])
        questions = memory.search("indent tabs spaces", types=["open_question"])
        self.assertEqual(len(questions), 1)
        self.assertEqual(memory.compact()["conflicts"], 0)

    def test_unreinforced_claims_fade_and_protected_types_stay(self) -> None:
        memory = self.memory()
        old = now_ms() - 400 * 86400_000
        assumption = memory.upsert("assumption", "Traffic stays low", "Under 10 rps", 0.6)
        preference = memory.upsert("preference", "Lan likes tables", "Tables in reports", 0.6)
        sourced = memory.upsert("assumption", "SLA is 99.9", "From the contract", 0.6, refs=["knowledge/contract.md"])
        memory.db.execute("update nodes set updated_at = ?", (old,))
        memory.db.commit()
        self.assertEqual(memory.compact()["faded"], 1)
        self.assertEqual(memory.get(assumption).status, "retired")
        self.assertEqual(memory.get(preference).status, "active")
        self.assertEqual(memory.get(sourced).status, "active")

    def test_the_model_resummarises_and_promotes_lessons_into_a_procedure(self) -> None:
        memory = self.memory()
        memory.upsert("preference", "Status updates", "Short", 0.8)
        memory.upsert("preference", "Status updates", "Five lines at most", 0.8)
        deploy = memory.upsert("service", "Billing API", "Charges customers")
        for index, text in enumerate(["Run migrations first", "Warm the cache", "Check the queue is empty"]):
            memory.relate(memory.upsert("lesson", text, f"Deploy step {index}"), "about", deploy)
        asked = []

        def judge(system, prompt):
            asked.append(prompt)
            if "summaries" in prompt:
                return {"summaries": [{"index": 0, "summary": "Short: five lines at most"}]}
            if "procedure" in prompt:
                return {"title": "Deploy the Billing API", "steps": "1. queue empty 2. migrations 3. warm cache"}
            return {}

        stats = memory.compact(judge)
        self.assertEqual((stats["summarised"], stats["promoted"]), (1, 1))
        self.assertEqual(memory.get("preference:status-updates").summary, "Short: five lines at most")
        procedure = memory.get("procedure:deploy-the-billing-api")
        self.assertEqual(procedure.status, "active")
        self.assertEqual(memory.resolve("lesson", "Warm the cache"), procedure.id)
        self.assertEqual(memory.compact(judge)["summarised"], 0)

    def test_due_after_many_ops_or_a_day(self) -> None:
        memory = self.memory()
        self.assertFalse(memory.compaction_due())
        memory.upsert("term", "MRR", "Monthly recurring revenue")
        self.assertTrue(memory.compaction_due())  # never compacted
        memory.set_meta("compacted_at", now_ms())
        self.assertFalse(memory.compaction_due())
        for index in range(COMPACT_EVERY_OPS):
            memory.upsert("term", f"T{index}", "x")
        self.assertTrue(memory.compaction_due())


class LearningTest(MemoryCase):
    def test_relations_make_stubs_for_entities_never_for_claims(self) -> None:
        memory = self.memory()
        found = {
            "nodes": [
                {"type": "decision", "title": "Use Postgres", "summary": "For billing", "confidence": 0.9, "scope": "project"},
                {"type": "wat", "title": "x", "summary": "y"},
            ],
            "edges": [
                {"from": "decision:Use Postgres", "rel": "affects", "to": "service:Billing API"},
                {"from": "decision:Use Postgres", "rel": "supersedes", "to": "decision:Use MySQL"},
                {"from": "decision:Use Postgres", "rel": "loves", "to": "person:Lan"},
            ],
        }
        nodes, relations = remember(memory, found, "chat", project_id="p1")
        self.assertEqual((nodes, relations), (["decision:p1:use-postgres"], 1))
        self.assertEqual(memory.get("service:p1:billing-api").summary, "")
        self.assertIsNone(memory.get("decision:p1:use-mysql"))
        self.assertEqual(memory.get("decision:p1:use-postgres").project_id, "p1")


class ProjectMemoryTest(MemoryCase):
    """design/multi-project-plan.md §5: one agent on projects A and B."""

    def test_the_same_name_in_two_projects_is_two_entries(self) -> None:
        memory = self.memory()
        a = memory.upsert("requirement", "Sign-up", "email and password", project_id="a")
        b = memory.upsert("requirement", "Sign-up", "phone number and OTP", project_id="b")
        self.assertNotEqual(a, b)
        self.assertEqual(memory.get(a).summary, "email and password")
        self.assertEqual(memory.get(b).summary, "phone number and OTP")

    def test_work_on_b_recalls_nothing_of_a_even_through_a_shared_person(self) -> None:
        memory = self.memory()
        lan = memory.upsert("person", "Lan", "designer")
        a = memory.upsert("decision", "Checkout in one page", "Lan decided one page checkout", project_id="a")
        memory.relate(a, "decided_in", lan)
        memory.upsert("decision", "Search by voice", "Lan wants voice search", project_id="b")
        recalled = {node.id for node in memory.working_set("Lan checkout voice decided", project="b")}
        self.assertNotIn(a, recalled)
        self.assertIn(lan, recalled)
        self.assertIn("decision:b:search-by-voice", recalled)
        #-- no project: only the general entries
        self.assertEqual({node.id for node in memory.search("Lan checkout voice", project="")}, {lan})

    def test_a_general_lesson_is_recalled_everywhere_and_one_naming_the_project_is_dropped(self) -> None:
        memory = self.memory()
        found = {"nodes": [
            {"type": "lesson", "title": "Verify email first", "summary": "verify the address before creating the account", "scope": "agent"},
            {"type": "lesson", "title": "Shopfront sign-up", "summary": "on Shopfront, Lan wants verification first", "scope": "agent"},
            {"type": "decision", "title": "OTP sign-up", "summary": "sign-up by OTP", "scope": "company"},
        ]}
        nodes, _ = remember(memory, found, "task", project_id="a", project_terms=["Shopfront", "Lan"])
        self.assertEqual(sorted(nodes), ["decision:a:otp-sign-up", "lesson:verify-email-first"])
        self.assertEqual([node.id for node in memory.search("verify address account", project="b")], ["lesson:verify-email-first"])
        #-- "company" from a project's work stays in the project
        self.assertEqual(memory.get("decision:a:otp-sign-up").scope, "project")

    def test_an_older_entry_is_the_same_one_only_in_its_own_project(self) -> None:
        memory = self.memory()
        memory.upsert("requirement", "Cart", "old entry")
        memory.db.execute("update nodes set project_id = 'a' where id = 'requirement:cart'")
        self.assertEqual(memory.upsert("requirement", "Cart", "more on A", project_id="a"), "requirement:cart")
        self.assertEqual(memory.upsert("requirement", "Cart", "on B", project_id="b"), "requirement:b:cart")
        #-- a general entry doesn't take over A's
        self.assertEqual(memory.upsert("requirement", "Cart", "in general"), "requirement:_:cart")

    def test_the_project_survives_a_snapshot(self) -> None:
        memory = self.memory()
        memory.upsert("requirement", "Cart", "on A", project_id="a")
        state = memory.export(1, 0, vectors=False)
        other = self.memory("other.db")
        other._import(state)
        self.assertEqual(other.get("requirement:a:cart").project_id, "a")


@unittest.skipUnless(HAS_VEC, "sqlite-vec isn't installed (it is in the runtime image)")
class VectorTest(MemoryCase):
    def vector_memory(self, name: str = "memory.db") -> Memory:
        memory = self.memory(name)
        memory.configure(WordEmbedder(), WordEmbedder.model, WordEmbedder.dim)
        return memory

    def test_vectors_find_what_words_alone_miss_and_fuse_with_full_text(self) -> None:
        memory = self.vector_memory()
        memory.upsert("service", "Payments", "charges customers cards monthly")
        memory.upsert("lesson", "Cache warmup", "warm the redis cache after deploys")
        self.assertEqual(memory.search("customers cards")[0].title, "Payments")
        #-- search embedded what was waiting
        self.assertEqual(memory.embed_pending(), 0)
        self.assertEqual(memory.db.execute("select count(*) from vecs").fetchone()[0], 2)

    def test_a_changed_model_drops_its_vectors(self) -> None:
        memory = self.vector_memory()
        memory.upsert("term", "MRR", "monthly recurring revenue")
        memory.embed_pending()
        memory.configure(WordEmbedder(), "other-model", WordEmbedder.dim)
        self.assertEqual(memory.db.execute("select count(*) from nodes where embedded = 1").fetchone()[0], 0)

    def test_snapshots_carry_vectors_to_the_next_computer(self) -> None:
        storage = FakeStorage()
        platform = FakePlatform(storage, WordEmbedder.model, WordEmbedder.dim)
        first = self.vector_memory("first.db")
        first.upsert("service", "Payments", "charges customers cards monthly")
        first.embed_pending()
        first.snapshot(platform, FakeKeys("k1"), "t", "a")
        self.assertIn("vectors", json.loads(base64.b64decode(json.loads(storage.objects["snapshots/v1.json"])["body"])))
        second = self.vector_memory("second.db")
        second.set_meta("restored", "0")
        second.restore(platform, FakeKeys("k1"), "t", "a")
        self.assertEqual(second.db.execute("select count(*) from nodes where embedded = 1").fetchone()[0], 1)
        self.assertEqual(second.search("customers cards")[0].title, "Payments")

    def test_near_duplicates_merge_when_the_model_confirms(self) -> None:
        memory = self.vector_memory()
        a = memory.upsert("service", "Billing API", "billing api charges customers monthly")
        b = memory.upsert("service", "The billing API", "billing api charges customers monthly")
        memory.upsert("service", "Search", "full text search over documents")
        stats = memory.compact(lambda system, prompt: {"same": [0]})
        self.assertEqual(stats["merged"], 1)
        self.assertEqual({memory.get(a).status, memory.get(b).status}, {"active", "retired"})


if __name__ == "__main__":
    unittest.main()


class SourcesTest(MemoryCase):
    def test_only_sources_of_known_forms_are_kept_and_provenance_doesnt_stop_fading(self) -> None:
        from agent_runtime.memory import clean_refs

        self.assertEqual(
            clean_refs(["https://acme.vn/docs/billing", 'mcp:notion/notion-fetch {"id": "p1"}', "knowledge/runbook.md", "task:" + "a" * 24, "chat:m1", "whatever", 3, "https://acme.vn/docs/billing"]),
            ["https://acme.vn/docs/billing", 'mcp:notion/notion-fetch {"id": "p1"}', "knowledge/runbook.md", "task:" + "a" * 24, "chat:m1"],
        )
        self.assertEqual(clean_refs(['mcp:github/get-file {"token": "ghp_abcdefghijklmnopqrstuvwxyz1234"}']), ['mcp:github/get-file {"token": "[secret removed]"}'])
        memory = self.memory()
        learned = memory.upsert("assumption", "Traffic stays low", "Under 10 rps", 0.6, refs=["chat:m1"])
        read = memory.upsert("assumption", "SLA is 99.9", "From the contract", 0.6, refs=["https://acme.vn/contract"])
        memory.upsert("assumption", "SLA is 99.9", "From the contract", 0.6, refs=["chat:m2"])
        self.assertEqual(memory.get(read).refs, ["https://acme.vn/contract", "chat:m2"])
        memory.db.execute("update nodes set updated_at = ?, last_used = null", (now_ms() - 400 * 86400_000,))
        memory.db.commit()
        memory.compact()
        self.assertEqual((memory.get(learned).status, memory.get(read).status), ("retired", "active"))
        self.assertIn("sources: https://acme.vn/contract", memory.render([memory.get(read)]))
