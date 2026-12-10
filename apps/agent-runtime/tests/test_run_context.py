"""What a run resends on every step stays small: outputs cut, history summarized past a size, a listed tool called by its
own name reaching call_tool; and a run's cost priced as the model behind a proxy is priced."""

import unittest

from agent_runtime import inner
from agent_runtime.inner import CONTEXT_MAX_TOKENS, TOOL_OUTPUT_MAX, as_listed_call
from agent_runtime.llm import token_cost


class OutputsTest(unittest.TestCase):
    def test_the_sdk_limits_are_ours(self) -> None:
        #-- against the pinned SDK: an upgrade that moves the constants fails here
        import openhands.tools.file_editor.editor as editor
        import openhands.tools.terminal.definition as terminal_definition
        import openhands.tools.terminal.terminal.terminal_session as terminal_session

        inner.keep_outputs_short()
        self.assertEqual(terminal_definition.MAX_CMD_OUTPUT_SIZE, TOOL_OUTPUT_MAX)
        self.assertEqual(terminal_session.MAX_CMD_OUTPUT_SIZE, TOOL_OUTPUT_MAX)
        self.assertEqual(editor.MAX_RESPONSE_LEN_CHAR, TOOL_OUTPUT_MAX)

    def test_a_long_output_is_cut_to_its_head_and_tail(self) -> None:
        from openhands.sdk.utils import maybe_truncate

        cut = maybe_truncate("a" * 50_000 + "END", truncate_after=TOOL_OUTPUT_MAX)
        self.assertLessEqual(len(cut), TOOL_OUTPUT_MAX)
        self.assertTrue(cut.endswith("END"))

    def test_history_is_summarized_past_the_token_limit(self) -> None:
        from openhands.sdk.context.condenser import LLMSummarizingCondenser

        fields = LLMSummarizingCondenser.model_fields
        self.assertIn("max_tokens", fields)
        self.assertGreater(CONTEXT_MAX_TOKENS, 30_000)


class ListedByNameTest(unittest.TestCase):
    available = {"terminal", "call_tool", "describe_tool", "finish"}

    def test_a_listed_tool_called_by_name_goes_through_call_tool(self) -> None:
        name, args = as_listed_call("get_task", {"id": "6b1aca1631e547d918b00c56", "security_risk": "LOW"}, self.available)
        self.assertEqual((name, args), ("call_tool", {"name": "get_task", "arguments": {"id": "6b1aca1631e547d918b00c56"}}))

    def test_a_loaded_tool_or_a_run_without_call_tool_is_left_alone(self) -> None:
        self.assertEqual(as_listed_call("terminal", {"command": "ls"}, self.available), ("terminal", {"command": "ls"}))
        self.assertEqual(as_listed_call("get_task", {}, {"terminal", "finish"}), ("get_task", {}))
        self.assertEqual(as_listed_call("str_replace </parameter", {}, self.available), ("str_replace </parameter", {}))

    def test_the_sdk_normalizes_through_it(self) -> None:
        import openhands.sdk.agent.agent as agent_module

        inner.listed_tools_by_name()
        self.assertEqual(agent_module.normalize_tool_call("list_my_tasks", {}, self.available), ("call_tool", {"name": "list_my_tasks", "arguments": {}}))


class ProxyPriceTest(unittest.TestCase):
    def test_a_claude_model_behind_a_proxy_is_priced_with_its_cache_discount(self) -> None:
        #-- Khoa's capped run (2026-12-10): 1.67M input, 1.56M of it cache reads, 105k cache writes, 9.6k out
        for provider in ("LITELLM", "PLATFORM"):
            cost = token_cost(provider, "claude-sonnet-5-5", 1_665_920, 1_561_077, 104_793, 9_648)
            self.assertAlmostEqual(cost, 1.01, delta=0.02)

    def test_another_model_behind_a_proxy_is_still_full_price(self) -> None:
        self.assertAlmostEqual(token_cost("LITELLM", "gpt-4o", 1_000_000, 900_000, 0, 0), 2.5, delta=0.001)



class LarkNotReachedTest(unittest.TestCase):
    def test_rate_limiting_and_outages_are_not_refused_credentials(self) -> None:
        import io
        import urllib.error
        from unittest import mock

        from agent_runtime import lark

        def failing(code):
            return mock.patch("urllib.request.urlopen", side_effect=urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(b"")))

        for code, transient in ((429, True), (503, True), (401, False)):
            with failing(code), self.assertRaises(lark.LarkError) as raised:
                lark.bot_info("https://open.larksuite.com", "t")
            self.assertEqual(raised.exception.transient, transient, code)
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("down")), self.assertRaises(lark.LarkError) as raised:
            lark.bot_info("https://open.larksuite.com", "t")
        self.assertTrue(raised.exception.transient)


if __name__ == "__main__":
    unittest.main()
