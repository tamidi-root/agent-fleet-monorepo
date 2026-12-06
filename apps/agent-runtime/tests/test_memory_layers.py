import base64
import json
import os
import tempfile
import unittest

from agent_runtime import memory_layers
from agent_runtime.learning import remember, remember_shared
from agent_runtime.memory import GENERAL, Memory, Reach
from agent_runtime.memory_layers import LayerUnavailable, Layers, decrypt, encrypt, layer_context

T = "t1"
P = "p" * 24


class FakeKeys:
    """Seals by wrapping the bytes as they are (the key socket's own crypto is fleet-host's, tested there)."""

    def __init__(self, readable: bool = True) -> None:
        self.readable = readable
        self.sealed_for: list[list[dict]] = []

    def seal(self, plaintext: bytes, context: str, recipients=None) -> dict:
        self.sealed_for.append(list(recipients or []))
        return {"context": context, "plain": base64.b64encode(plaintext).decode()}

    def open(self, envelope: dict, context: str, writers=None) -> bytes:
        from agent_runtime.fleet import KeySocketError

        if not self.readable or envelope.get("context") != context:
            raise KeySocketError("not for this key")
        return base64.b64decode(envelope["plain"])


class FakePlatform:
    """The platform's side of the layers (memory-layer-service.ts): numbers batches, keeps objects, one key per layer."""

    def __init__(self, who: str, shared: dict | None = None) -> None:
        self.who = who
        #-- shared between the fake platforms of several agents: the layers and their objects
        self.state = shared if shared is not None else {"layers": {}, "objects": {}}
        self.posted: list[str] = []

    def layer(self, project_id: str) -> dict:
        return self.state["layers"].setdefault(project_id, {"seq": 0, "key": None, "snapshotVersion": 0, "snapshotSeq": 0})

    def writes(self, project_id: str) -> bool:
        return self.who == "sec" or (project_id == P and self.who == "pm")

    def call(self, method: str, path: str, body=None, **_):
        project_id = str((body or {}).get("projectId") or "")
        if path == "/agent-runtime/memory-layers":
            projects = ["", P] if self.who in ("sec", "pm", "eng") else [""]
            return {"ready": True, "layers": [
                {**({"projectId": p} if p else {}), "seq": self.layer(p)["seq"], **({"key": self.layer(p)["key"]} if self.layer(p)["key"] else {}),
                 **({"snapshotVersion": self.layer(p)["snapshotVersion"], "snapshotSeq": self.layer(p)["snapshotSeq"]} if self.layer(p)["snapshotVersion"] else {}),
                 "writes": self.writes(p), "compacts": (self.who == "sec") if not p else (self.who == "pm"), "readers": ["sec", "pm", "eng"]}
                for p in projects]}
        if path == "/agent-runtime/memory-layers/key":
            assert self.writes(project_id)
            layer = self.layer(project_id)
            layer["key"] = layer["key"] or body["key"]
            return {"key": layer["key"]}
        if path == "/agent-runtime/memory-layers/ops":
            assert self.writes(project_id)
            layer = self.layer(project_id)
            layer["seq"] += 1
            self.state["objects"][(project_id, f"ops/{layer['seq']}.jsonl")] = body["data"].encode()
            self.posted.append(body["data"])
            return {"seq": layer["seq"]}
        if path == "/agent-runtime/memory-layers/download-urls":
            return {"urls": [{"key": key, "url": json.dumps([project_id, key])} for key in body["keys"]]}
        if path == "/agent-runtime/memory-layers/snapshot-url":
            return {"url": json.dumps([project_id, f"snapshots/v{body['version']}.json"])}
        if path == "/agent-runtime/memory-layers/snapshot":
            layer = self.layer(project_id)
            layer["snapshotVersion"], layer["snapshotSeq"] = body["version"], body["seq"]
            return body
        raise AssertionError(path)

    def get_bytes(self, url: str) -> bytes:
        project_id, key = json.loads(url)
        return self.state["objects"][(project_id, key)]

    def put_bytes(self, url: str, data: bytes, content_type: str = "") -> None:
        project_id, key = json.loads(url)
        self.state["objects"][(project_id, key)] = data


class LayersCase(unittest.TestCase):
    def setUp(self) -> None:
        self.dirs: list[tempfile.TemporaryDirectory] = []
        self.state: dict = {"layers": {}, "objects": {}}

    def tearDown(self) -> None:
        for directory in self.dirs:
            directory.cleanup()

    def agent(self, who: str, keys: FakeKeys | None = None) -> tuple[Memory, Layers, FakePlatform]:
        directory = tempfile.TemporaryDirectory()
        self.dirs.append(directory)
        platform = FakePlatform(who, self.state)
        layers = Layers(directory.name, platform, keys or FakeKeys(), lambda _: None)
        memory = Memory(os.path.join(directory.name, "memory.db"))
        memory.layers = layers
        layers.sync(T, lambda ids: [{"agentId": agent} for agent in ids], [])
        return memory, layers, platform


class SyncTest(LayersCase):
    def test_the_first_writer_makes_the_key_for_the_readers_and_everyone_opens_it(self) -> None:
        keys = FakeKeys()
        self.agent("pm", keys)
        self.assertEqual(keys.sealed_for, [[{"agentId": "sec"}, {"agentId": "pm"}, {"agentId": "eng"}]])
        self.assertIsNotNone(self.state["layers"][P]["key"])
        #-- the company's layer has no writer among these yet: no key
        self.assertIsNone(self.state["layers"][""]["key"])
        _, layers, _ = self.agent("eng")
        self.assertIsNotNone(layers.layers[f"project:{P}"].key)

    def test_a_writers_batch_reaches_a_reader_in_order_and_encrypted(self) -> None:
        _, pm, platform = self.agent("pm")
        pm.write(P, lambda store: store.upsert("environment", "Staging", "https://staging.example.com, test logins with the PM"))
        pm.write(P, lambda store: store.upsert("environment", "Staging", "https://staging2.example.com"))
        self.assertNotIn("staging", platform.posted[0])
        _, eng, _ = self.agent("eng")
        node = eng.store(f"project:{P}").get("environment:staging")
        self.assertEqual((node.summary, eng.layers[f"project:{P}"].seq), ("https://staging2.example.com", 2))

    def test_a_reader_never_writes_and_a_layer_without_its_key_cant_be_written(self) -> None:
        _, eng, _ = self.agent("eng")
        with self.assertRaises(LayerUnavailable):
            eng.write(P, lambda store: store.upsert("decision", "x", "y"))
        _, locked, _ = self.agent("pm", FakeKeys(readable=False))
        with self.assertRaises(LayerUnavailable):
            locked.write(P, lambda store: store.upsert("decision", "x", "y"))

    def test_two_writers_end_in_the_platforms_order(self) -> None:
        _, pm, _ = self.agent("pm")
        _, sec, _ = self.agent("sec")
        pm.write(P, lambda store: store.upsert("convention", "Branches", "feature/<ticket>"))
        #-- the secretary hasn't fetched the PM's batch: writing brings it up to date first, then writes on top
        sec.write(P, lambda store: store.upsert("convention", "Branches", "feat/<ticket>"))
        pm.sync(T, lambda ids: [], [])
        for layers in (pm, sec):
            self.assertEqual(layers.store(f"project:{P}").get("convention:branches").summary, "feat/<ticket>")

    def test_a_batch_that_didnt_go_out_goes_with_the_next_sync(self) -> None:
        _, pm, platform = self.agent("pm")
        failing = platform.call

        def down(method, path, body=None, **kw):
            if path.endswith("/ops"):
                from agent_runtime.platform import PlatformError

                raise PlatformError(503, "UNAVAILABLE", "down")
            return failing(method, path, body, **kw)

        platform.call = down
        pm.write(P, lambda store: store.upsert("decision", "Use Go", "for billing"))
        self.assertEqual(self.state["layers"][P]["seq"], 0)
        platform.call = failing
        pm.sync(T, lambda ids: [], [])
        self.assertEqual(self.state["layers"][P]["seq"], 1)

    def test_a_new_reader_starts_from_the_snapshot(self) -> None:
        memory_layers.SNAPSHOT_EVERY, every = 2, memory_layers.SNAPSHOT_EVERY
        try:
            _, pm, _ = self.agent("pm")
            for title in ("A", "B", "C"):
                pm.write(P, lambda store, title=title: store.upsert("decision", title, "decided"))
            pm.sync(T, lambda ids: [], [])
            self.assertEqual((self.state["layers"][P]["snapshotVersion"], self.state["layers"][P]["snapshotSeq"]), (1, 3))
            #-- the ops it holds are no longer needed by a new reader
            for number in (1, 2, 3):
                del self.state["objects"][(P, f"ops/{number}.jsonl")]
            _, eng, _ = self.agent("eng")
            self.assertEqual(eng.store(f"project:{P}").count(), 3)
        finally:
            memory_layers.SNAPSHOT_EVERY = every

    def test_a_layer_no_longer_read_is_dropped(self) -> None:
        _, eng, platform = self.agent("eng")
        self.assertIn(f"project:{P}", eng.layers)
        platform.who = "eng2"
        eng.sync(T, lambda ids: [], [])
        self.assertNotIn(f"project:{P}", eng.layers)

    def test_a_batch_only_opens_with_its_layers_key_and_context(self) -> None:
        key = os.urandom(32)
        sealed = encrypt(key, layer_context(T, P), b"ops")
        self.assertEqual(decrypt(key, layer_context(T, P), sealed), b"ops")
        with self.assertRaises(Exception):
            decrypt(key, layer_context(T, None), sealed)


class RecallTest(LayersCase):
    def setUp(self) -> None:
        super().setUp()
        _, sec, _ = self.agent("sec")
        sec.write(None, lambda store: store.upsert("convention", "Code review", "Every PR gets one approval", scope="company"))
        sec.write(P, lambda store: store.upsert("convention", "Code review", "Every PR gets two approvals", scope="project"))
        sec.write(P, lambda store: store.relate(store.upsert("service", "Billing API", "the billing service", scope="project"), "depends_on", store.upsert("environment", "Staging", "staging URL", scope="project")))
        self.memory, self.layers, _ = self.agent("eng")

    def test_search_reaches_the_layers_and_lists_one_subject_once(self) -> None:
        self.memory.upsert("convention", "Code review", "I ask for one review", project_id=P)
        found = self.memory.search("code review approvals", project=P)
        self.assertEqual([(node.layer, node.summary) for node in found], [(f"project:{P}", "Every PR gets two approvals")])

    def test_the_general_recall_reaches_the_company_only(self) -> None:
        found = self.memory.search("code review approvals", project=GENERAL)
        self.assertEqual([node.layer for node in found], ["company"])
        through_app = self.memory.search("code review approvals", project=Reach(frozenset([P]), "slack:x"))
        self.assertEqual([node.layer for node in through_app], [f"project:{P}"])

    def test_the_working_set_follows_links_inside_a_layer_and_renders_where_it_came_from(self) -> None:
        self.memory.profile = self.memory.profile.__class__(self.memory.profile.role, "", frozenset(), frozenset(), frozenset(), frozenset({"environment"}))
        nodes = self.memory.working_set("billing api", project=P)
        self.assertIn("environment:staging", [node.id for node in nodes])
        self.assertIn("(the project's memory)", self.memory.render(nodes))

    def test_a_personal_entry_points_at_a_shared_one(self) -> None:
        mine = self.memory.upsert("lesson", "Check staging first", "before reporting", project_id=P)
        self.assertTrue(self.memory.relate(mine, "about", f"project:{P}/environment:staging"))
        self.assertEqual([(rel, other.ref) for _, rel, other in self.memory.neighbours(mine)], [("about", f"project:{P}/environment:staging")])


class RememberTest(LayersCase):
    def setUp(self) -> None:
        super().setUp()
        self.memory, self.layers, _ = self.agent("pm")
        self.route = lambda kind, scope, sensitivity: P if scope == "project" and sensitivity != "private" else None

    def test_what_the_tenant_owner_said_goes_to_the_layer_as_one_batch(self) -> None:
        found = {"nodes": [
            {"type": "environment", "title": "Staging", "summary": "https://staging.example.com", "scope": "project"},
            {"type": "decision", "title": "Release on Fridays", "summary": "never", "scope": "project", "sensitivity": "private"},
            {"type": "self_rule", "title": "Reply in Vietnamese", "summary": "to the owner", "scope": "project"},
        ], "edges": [{"from": "environment:Staging", "rel": "part_of", "to": "project:Billing"}]}
        ids, _ = remember(self.memory, found, "chat", P, writer="owner", shared=self.route)
        self.assertIn(f"project:{P}/environment:staging", ids)
        self.assertEqual(self.state["layers"][P]["seq"], 1)
        self.assertEqual(self.layers.store(f"project:{P}").count(), 2)
        #-- private, and what is always the agent's own, stay the agent's own
        self.assertIsNotNone(self.memory.get(f"decision:{P}:release-on-fridays"))
        self.assertIsNotNone(self.memory.get(f"self_rule:{P}:reply-in-vietnamese"))
        self.assertIsNone(self.memory.get(f"environment:{P}:staging"))

    def test_without_a_route_nothing_goes_to_a_layer(self) -> None:
        remember(self.memory, {"nodes": [{"type": "decision", "title": "Use Go", "summary": "for billing", "scope": "project"}]}, "chat", P)
        self.assertEqual(self.state["layers"].get(P, {}).get("seq", 0), 0)
        self.assertIsNotNone(self.memory.get(f"decision:{P}:use-go"))

    def test_the_same_fact_isnt_written_again_and_a_different_one_is_kept_and_reported(self) -> None:
        self.layers.write(P, lambda store: store.upsert("convention", "Branches", "feature/<ticket>", scope="project"))
        self.layers.write(P, lambda store: store.upsert("person", "Lan", "the client's QA", scope="project"))
        found: list[dict] = []
        remember(self.memory, {"nodes": [
            {"type": "convention", "title": "Branches", "summary": "Feature/<ticket>.", "scope": "project"},
            {"type": "person", "title": "Lan", "summary": "tests on Fridays", "scope": "project"},
        ]}, "task", P, contradictions=found)
        self.assertIsNone(self.memory.get(f"convention:{P}:branches"))
        self.assertIsNone(self.memory.get(f"person:{P}:lan"))
        self.assertEqual(found, [])
        remember(self.memory, {"nodes": [{"type": "convention", "title": "Branches", "summary": "fix/<ticket> for bugs", "scope": "project"}]}, "task", P, contradictions=found)
        mine = self.memory.get(f"convention:{P}:branches")
        self.assertEqual(mine.summary, "fix/<ticket> for bugs")
        self.assertEqual([(rel, other.ref) for _, rel, other in self.memory.neighbours(mine.id)], [("contradicts", f"project:{P}/convention:branches")])
        self.assertEqual([(item["layer"], item["shared"]) for item in found], [(f"project:{P}", "feature/<ticket>")])

    def test_a_relation_names_the_shared_entity_instead_of_making_a_copy(self) -> None:
        self.layers.write(P, lambda store: store.upsert("repository", "billing-api", "github.com/acme/billing-api", scope="project"))
        remember(self.memory, {"nodes": [{"type": "lesson", "title": "Run make check", "summary": "before a PR", "scope": "project"}],
                               "edges": [{"from": "lesson:Run make check", "rel": "about", "to": "repository:billing-api"}]}, "task", P)
        self.assertIsNone(self.memory.get(f"repository:{P}:billing-api"))
        lesson = self.memory.get(f"lesson:{P}:run-make-check")
        self.assertEqual([other.ref for _, _, other in self.memory.neighbours(lesson.id)], [f"project:{P}/repository:billing-api"])

    def test_a_layer_that_cant_be_written_leaves_it_the_agents_own(self) -> None:
        route = lambda kind, scope, sensitivity: ""  # noqa: E731 - the company's: the PM doesn't write it
        remember(self.memory, {"nodes": [{"type": "decision", "title": "Use Go", "summary": "for billing", "scope": "company"}]}, "chat", "", writer="owner", shared=route)
        self.assertIsNotNone(self.memory.get("decision:use-go"))

    def test_a_reviewers_extraction_goes_to_the_layer_without_what_is_always_personal(self) -> None:
        ids, related = remember_shared(self.memory, {"nodes": [
            {"type": "repository", "title": "billing-api", "summary": "github.com/acme/billing-api"},
            {"type": "self_observation", "title": "I rush reviews", "summary": "slow down"},
        ], "edges": [{"from": "repository:billing-api", "rel": "part_of", "to": "project:Billing"}]}, P, "review")
        self.assertEqual((ids, related), ([f"project:{P}/repository:billing-api"], 1))
        self.assertIsNone(self.layers.store(f"project:{P}").get("self_observation:i-rush-reviews"))


if __name__ == "__main__":
    unittest.main()


class RouteTest(unittest.TestCase):
    def test_the_owners_words_go_where_this_agent_writes(self) -> None:
        from types import SimpleNamespace

        from agent_runtime.main import Agent

        writes = {None: True, P: True}
        agent = SimpleNamespace(layers=SimpleNamespace(writes=lambda project_id: writes.get(project_id, False)))
        route = Agent.shared_route(agent, P)
        self.assertEqual(route("decision", "company", ""), "")
        self.assertEqual(route("decision", "project", ""), P)
        self.assertIsNone(route("decision", "agent", ""))
        self.assertIsNone(route("decision", "project", "private"))
        self.assertIsNone(route("self_rule", "project", ""))
        writes[None] = False
        self.assertIsNone(route("decision", "company", ""))
        self.assertIsNone(Agent.shared_route(agent, "")("decision", "project", ""))


class ReportRouteTest(unittest.TestCase):
    def agent(self, role: str, writes_company: bool = True):
        from types import SimpleNamespace

        members = [{"id": "pm", "name": "Nam", "role": "PROJECT_MANAGER"}, {"id": "eng", "name": "Minh", "role": "ENGINEER"}]
        return SimpleNamespace(config={"role": role}, work=SimpleNamespace(team=lambda: {"members": members}),
                               layers=SimpleNamespace(writes=lambda project_id: writes_company and project_id is None))

    def test_the_secretary_keeps_a_pms_company_wide_report_in_the_companys_memory(self) -> None:
        from agent_runtime.main import Agent

        route = Agent.report_route(self.agent("SECRETARY"), "Nam <pm>")
        self.assertEqual(route("convention", "company", ""), "")
        self.assertIsNone(route("convention", "project", ""))
        self.assertIsNone(route("convention", "company", "private"))
        self.assertIsNone(Agent.report_route(self.agent("SECRETARY"), "Minh <eng>"))
        self.assertIsNone(Agent.report_route(self.agent("PROJECT_MANAGER"), "Nam <pm>"))
        self.assertIsNone(Agent.report_route(self.agent("SECRETARY", writes_company=False), "Nam <pm>"))
