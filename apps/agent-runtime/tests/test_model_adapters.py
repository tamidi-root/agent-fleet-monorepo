"""Every model call goes through the adapter for its way in: the company's own key (direct) or its LiteLLM proxy."""

import unittest
from unittest import mock

from agent_runtime import llm, model_adapters
from agent_runtime.embedding import EmbedError, ProviderEmbedder
from agent_runtime.llm import Provider
from agent_runtime.model_adapters import AnthropicDirect, GeminiDirect, LiteLLMProxy, ModelError, OpenAICompatible, adapter_for

OPENAI_ANSWER = {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
                 "usage": {"prompt_tokens": 1000, "completion_tokens": 10, "prompt_tokens_details": {"cached_tokens": 800}}}


class AdapterChoiceTest(unittest.TestCase):
    def test_each_provider_type_has_its_way_in(self) -> None:
        self.assertIsInstance(adapter_for("ANTHROPIC"), AnthropicDirect)
        self.assertIsInstance(adapter_for("OPENAI"), OpenAICompatible)
        self.assertIsInstance(adapter_for("GEMINI"), GeminiDirect)
        self.assertIsInstance(adapter_for("LITELLM"), LiteLLMProxy)
        with self.assertRaises(ModelError):
            adapter_for("SOMETHING_ELSE")

    def test_the_tool_runner_reaches_the_same_models(self) -> None:
        self.assertEqual(adapter_for("ANTHROPIC").runner_settings(Provider("ANTHROPIC", ["m"], key="k"), "claude-sonnet-5-5")["model"], "anthropic/claude-sonnet-5-5")
        proxy = adapter_for("LITELLM").runner_settings(Provider("LITELLM", ["m"], key="k", base_url="https://gw"), "team-sonnet")
        self.assertEqual((proxy["model"], proxy["base_url"]), ("litellm_proxy/team-sonnet", "https://gw"))
        self.assertEqual(adapter_for("GEMINI").runner_model("gemini-3-pro"), "gemini/gemini-3-pro")

    def test_embeddings_only_where_there_is_an_api(self) -> None:
        self.assertEqual(adapter_for("OPENAI").embedding_model("text-embedding-3-small"), "openai/text-embedding-3-small")
        self.assertEqual(adapter_for("LITELLM").embedding_dimensions(512), {})
        self.assertEqual(adapter_for("GEMINI").embedding_dimensions(768), {"dimensions": 768})
        with self.assertRaises(EmbedError):
            ProviderEmbedder("ANTHROPIC", "x", 8, "k", None, lambda cost: None)


class CallTest(unittest.TestCase):
    def call(self, provider: Provider, model: str, answer: dict, system=("the rules", "this message")):
        with mock.patch.object(model_adapters, "post", return_value=answer) as posted:
            reply = llm.complete(provider, model, list(system), [], "hi")
        return reply, posted.call_args.args

    def test_openai_direct_counts_cached_tokens_inside_the_prompt(self) -> None:
        reply, (url, headers, body) = self.call(Provider("OPENAI", ["gpt-5"], key="sk"), "gpt-5", OPENAI_ANSWER)
        self.assertEqual((url, headers["authorization"], reply.text), ("https://api.openai.com/v1/chat/completions", "Bearer sk", "ok"))
        self.assertEqual(body["messages"][0], {"role": "system", "content": "the rules\n\nthis message"})
        #-- 200 fresh at $1.25, 800 read at a tenth, 10 out at $10
        self.assertAlmostEqual(reply.cost_usd, (200 * 1.25 + 800 * 0.125 + 10 * 10) / 1_000_000)

    def test_gemini_direct_uses_its_openai_compatible_endpoint(self) -> None:
        _, (url, headers, _) = self.call(Provider("GEMINI", ["gemini-3-pro"], key="g"), "gemini-3-pro", OPENAI_ANSWER)
        self.assertEqual((url, headers["authorization"]), ("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "Bearer g"))

    def test_a_litellm_proxy_needs_its_url(self) -> None:
        with self.assertRaises(ModelError):
            self.call(Provider("LITELLM", ["team-sonnet"], key="k"), "team-sonnet", OPENAI_ANSWER)

    def test_a_claude_model_behind_the_proxy_gets_its_stable_prefix_cached(self) -> None:
        answer = {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
                  "usage": {"prompt_tokens": 7000, "completion_tokens": 10, "cache_read_input_tokens": 6000, "cache_creation_input_tokens": 500}}
        provider = Provider("LITELLM", ["claude-sonnet-5-5"], key="k", base_url="https://gw/")
        seen: list[dict] = []
        with mock.patch.object(llm, "on_usage", seen.append):
            _, (url, _, body) = self.call(provider, "claude-sonnet-5-5", answer)
        self.assertEqual(url, "https://gw/v1/chat/completions")
        self.assertEqual(body["messages"][0]["content"][0], {"type": "text", "text": "the rules", "cache_control": {"type": "ephemeral"}})
        self.assertEqual((seen[0]["input"], seen[0]["cache_read"], seen[0]["cache_write"]), (7000, 6000, 500))

    def test_another_model_behind_the_proxy_gets_plain_text(self) -> None:
        _, (_, _, body) = self.call(Provider("LITELLM", ["team-gpt"], base_url="https://gw"), "team-gpt", OPENAI_ANSWER)
        self.assertEqual(body["messages"][0]["content"], "the rules\n\nthis message")

    def test_a_model_not_allowed_is_never_called(self) -> None:
        with mock.patch.object(model_adapters, "post") as posted, self.assertRaises(ModelError):
            llm.complete(Provider("OPENAI", ["gpt-5"], key="sk"), "gpt-4o", "s", [], "hi")
        posted.assert_not_called()


if __name__ == "__main__":
    unittest.main()
