import json
import unittest

from agent_runtime.platform_tools import ACCEPT, PlatformTools

SEALED = {"v": 1, "wraps": [], "nonce": "n", "body": "b", "by": "k", "sig": "s"}


class FakePlatform:
    def __init__(self, results: dict) -> None:
        self.results = results
        self.calls: list[tuple] = []

    def call(self, method, path, body=None, accept=None, **_):
        self.calls.append((method, path, body, accept))
        result = self.results[body["method"]] if body["method"] != "tools/call" else self.results[body["params"]["name"]]
        return {"jsonrpc": "2.0", "id": body["id"], "result": result}


TOOLS = {"tools": [
    {"name": "list_members", "description": "Every member.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "get_member", "description": "One member.", "inputSchema": {"type": "object", "properties": {"id": {"type": "string", "description": "Its id"}}, "required": ["id"]}},
]}


class PlatformToolsTest(unittest.TestCase):
    def make(self, results: dict):
        platform = FakePlatform({"tools/list": TOOLS, **results})
        opened: list[str] = []

        def open_sealed(envelope, context):
            opened.append(context)
            if "secret" in context:
                raise ValueError("not for you")
            return {"opened": context}

        return PlatformTools(platform, open_sealed, lambda: "t1", lambda _: None), platform, opened

    def test_the_platforms_tools_become_the_agents(self) -> None:
        tools, platform, _ = self.make({"get_member": {"content": [], "structuredContent": {"id": "a1", "name": "Lisa", "role": "SECRETARY"}}})
        helpers = {helper.name: helper for helper in tools.helpers()}
        self.assertEqual(set(helpers), {"list_members", "get_member"})
        self.assertEqual(helpers["get_member"].fields, {"id": (str, "Its id")})
        self.assertIn("Lisa", helpers["get_member"].run({"id": "a1"}))
        self.assertEqual(platform.calls[-1][1:], ("/agent-runtime/mcp", {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_member", "arguments": {"id": "a1"}}}, ACCEPT))
        #-- listed once, not on every run
        tools.helpers()
        self.assertEqual([call[2]["method"] for call in platform.calls].count("tools/list"), 1)

    def test_sealed_fields_are_opened_with_contexts_worked_out_here(self) -> None:
        detail = {"task": {"id": "x1", "ref": "T1", "content": SEALED}, "events": [{"ref": "E1", "type": "HANDED_IN", "envelope": SEALED}],
                  "children": [{"ref": "T2", "outputs": SEALED}], "project": {"id": "p1", "goal": SEALED}, "card": {"secret": SEALED}}
        tools, _, opened = self.make({"get_task": {"content": [], "structuredContent": detail}})
        tools.listed = TOOLS["tools"] + [{"name": "get_task"}]
        tools.listed_at = 1e12
        result = json.loads(tools.call("get_task", {"id": "x1"}))
        self.assertEqual(result["task"]["content"], {"opened": "t1/task/T1/content"})
        self.assertEqual(result["events"][0]["content"]["opened"], opened[1])
        self.assertIn("T1", opened[1])
        self.assertIn("E1", opened[1])
        self.assertEqual(result["children"][0]["outputs"], {"opened": "t1/task/T2/outputs"})
        self.assertEqual(result["project"]["goal"], {"opened": "t1/project/p1/goal"})
        #-- a sealed field the runtime has no context for never reaches the model
        self.assertEqual(result["card"], {})
        self.assertNotIn("wraps", json.dumps(result))

    def test_a_refusal_is_the_tools_answer(self) -> None:
        tools, _, _ = self.make({"get_member": {"isError": True, "content": [{"type": "text", "text": "NOT_FOUND: No such member"}]}})
        tools.tools()
        self.assertEqual(tools.call("get_member", {"id": "zz"}), "Error: NOT_FOUND: No such member")


if __name__ == "__main__":
    unittest.main()


class KnowledgeStatesTest(unittest.TestCase):
    def test_list_knowledge_shows_names_and_states_never_the_text(self) -> None:
        listed = {"items": [{"id": "k1", "projectId": "p1", "kind": "REFERENCE", "content": SEALED, "type": "PDF", "processing": {"version": 2, "state": "FAILED", "failure": "TOO_LARGE"}}]}
        platform = FakePlatform({"tools/list": {"tools": [{"name": "list_knowledge"}]}, "list_knowledge": {"content": [], "structuredContent": listed}})
        contexts: list[str] = []

        def open_sealed(envelope, context):
            contexts.append(context)
            return {"name": "Price list", "detail": "secret prices", "file": {"name": "prices.pdf", "key": "k"}}

        result = json.loads(PlatformTools(platform, open_sealed, lambda: "t1", lambda _: None).call("list_knowledge", {}))
        self.assertEqual(contexts, ["t1/project/p1/knowledge/REFERENCE"])
        self.assertEqual((result["items"][0]["name"], result["items"][0]["file"], result["items"][0]["processing"]["failure"]), ("Price list", "prices.pdf", "TOO_LARGE"))
        self.assertNotIn("secret prices", json.dumps(result))
