"""Every model call goes through the adapter for its way in: the company's own key (direct) or its LiteLLM proxy."""

import unittest

from agent_runtime.inner import make_llm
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



class ThinkingBindingBehindAProxyTest(unittest.TestCase):
    """A long run's condensed history keeps thinking blocks bound to the conversation before it: Anthropic refused the
    whole request ("bound to a different conversation"). Behind a proxy too, the run asks it to drop such blocks."""

    def test_a_claude_model_behind_either_proxy_drops_the_blocks_the_condenser_cut_off(self) -> None:
        for kind in ("LITELLM", "PLATFORM"):
            with self.subTest(kind):
                runner = make_llm(Provider(kind, ["claude-sonnet-5-5"], key="k", base_url="https://l"), "claude-sonnet-5-5", "agent")
                self.assertEqual(runner.extra_headers["anthropic-beta"], "thinking-binding-controls-2026-08-01")
                self.assertEqual(runner.litellm_extra_body["thinking"]["block_binding"], {"prefix_mismatch_behavior": "drop_block"})
        self.assertIn("part:task", str(runner.litellm_extra_body["metadata"]))
        other = make_llm(Provider("LITELLM", ["gpt-5"], key="k", base_url="https://l"), "gpt-5", "agent")
        self.assertNotIn("thinking", other.litellm_extra_body or {})


class PlatformTokensTest(unittest.TestCase):
    """The platform's LiteLLM with the agent's own key: every call says which part of the work it is for."""

    def test_a_chat_call_is_tagged_chat_and_needs_the_agents_key(self) -> None:
        provider = Provider("PLATFORM", ["claude-sonnet-5-5"], key="sk-agent", base_url="https://litellm.tamidi.com")
        with mock.patch.object(model_adapters, "post", return_value=OPENAI_ANSWER) as posted:
            llm.complete(provider, "claude-sonnet-5-5", "rules", [], "hi")
        url, headers, body = posted.call_args.args
        self.assertEqual((url, headers["authorization"]), ("https://litellm.tamidi.com/v1/chat/completions", "Bearer sk-agent"))
        self.assertEqual(body["metadata"], {"tags": ["part:chat"]})
        with self.assertRaises(ModelError):
            llm.complete(Provider("PLATFORM", ["m"], base_url="https://litellm.tamidi.com"), "m", "rules", [], "hi")

    def test_the_tool_runner_and_embeddings_are_tagged_too(self) -> None:
        platform = adapter_for("PLATFORM")
        self.assertEqual(make_llm(Provider("PLATFORM", ["gpt-5"], key="k", base_url="https://l"), "gpt-5", "agent").litellm_extra_body,
                         {"metadata": {"tags": ["part:task"]}})
        self.assertEqual(platform.embedding_extras(), {"extra_body": {"metadata": {"tags": ["part:memory"]}}})
        self.assertEqual(adapter_for("OPENAI").embedding_extras(), {})


class OutOfCreditTest(unittest.TestCase):
    """Out of credit with one provider: the next in the company's order of use takes the call, at the same tier."""

    def test_what_counts_as_out_of_credit(self) -> None:
        self.assertTrue(model_adapters.out_of_credit(ModelError('422: {"error": {"type": "budget_exceeded"}}')))
        self.assertTrue(model_adapters.out_of_credit(ModelError("400: Your credit balance is too low to access the Anthropic API")))
        self.assertTrue(model_adapters.out_of_credit(ModelError('429: {"error": {"code": "insufficient_quota"}}')))
        self.assertFalse(model_adapters.out_of_credit(ModelError("429: rate limit reached for requests")))
        self.assertTrue(model_adapters.rate_limited(ModelError("429: rate limit reached for requests")))
        self.assertTrue(model_adapters.rate_limited(ModelError('429: {"type": "error", "error": {"type": "rate_limit_error"}}')))
        self.assertTrue(model_adapters.rate_limited(ModelError("429: Too Many Requests")))
        self.assertFalse(model_adapters.rate_limited(ModelError('429: {"error": {"code": "insufficient_quota"}}')))
        self.assertFalse(model_adapters.rate_limited(ModelError("500: internal error")))
        self.assertTrue(model_adapters.paused(ModelError("401: Team=t1 is blocked")))

    def test_the_next_provider_takes_the_call(self) -> None:
        platform = Provider("PLATFORM", ["claude-haiku-5-5"], key="sk-agent", base_url="https://gw", priority=0)
        anthropic = Provider("ANTHROPIC", ["claude-opus-5-5", "claude-haiku-5-5"], key="sk-ant", priority=1)
        answer = {"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": {"input_tokens": 10, "output_tokens": 2}}
        spent: list[str] = []

        def post(url, headers, body):
            if "gw" in url:
                raise ModelError('422: {"error": {"type": "budget_exceeded"}}')
            return answer

        def following(provider, limited):
            spent.append(provider.type)
            return anthropic

        with mock.patch.object(model_adapters, "post", side_effect=post), mock.patch.object(llm, "next_provider", following):
            reply = llm.complete(platform, "claude-haiku-5-5", "rules", [], "hi")
        self.assertEqual((reply.text, reply.model, spent), ("ok", "claude-haiku-5-5", ["PLATFORM"]))

    def test_none_left_is_out_of_credit(self) -> None:
        platform = Provider("PLATFORM", ["claude-haiku-5-5"], key="sk-agent", base_url="https://gw")
        with mock.patch.object(model_adapters, "post", side_effect=ModelError("422: budget_exceeded")), mock.patch.object(llm, "next_provider", lambda provider, limited: None):
            with self.assertRaises(llm.OutOfCredit):
                llm.complete(platform, "claude-haiku-5-5", "rules", [], "hi")

    def test_a_rate_limit_hands_the_call_to_the_next(self) -> None:
        openai = Provider("OPENAI", ["gpt-5-mini"], key="sk-oa", priority=0)
        anthropic = Provider("ANTHROPIC", ["claude-haiku-5-5"], key="sk-ant", priority=1)
        answer = {"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": {"input_tokens": 10, "output_tokens": 2}}
        asked: list[tuple[str, bool]] = []

        def post(url, headers, body):
            if "openai" in url:
                raise ModelError("429: Rate limit reached for gpt-5-mini")
            return answer

        def following(provider, limited):
            asked.append((provider.type, limited))
            return anthropic

        with mock.patch.object(model_adapters, "post", side_effect=post), mock.patch.object(llm, "next_provider", following):
            reply = llm.complete(openai, "gpt-5-mini", "rules", [], "hi")
        self.assertEqual((reply.text, reply.model, asked), ("ok", "claude-haiku-5-5", [("OPENAI", True)]))

    def test_rate_limited_everywhere_is_not_out_of_credit(self) -> None:
        openai = Provider("OPENAI", ["gpt-5-mini"], key="sk-oa")
        with mock.patch.object(model_adapters, "post", side_effect=ModelError("429: rate limit")), mock.patch.object(llm, "next_provider", lambda provider, limited: None):
            with self.assertRaises(ModelError) as caught:
                llm.complete(openai, "gpt-5-mini", "rules", [], "hi")
        self.assertNotIsInstance(caught.exception, llm.OutOfCredit)

    def test_another_providers_model_of_the_same_tier(self) -> None:
        openai = Provider("OPENAI", ["gpt-5-mini", "gpt-5"])
        self.assertEqual(llm.same_tier(openai, "claude-haiku-5-5"), "gpt-5-mini")
        self.assertEqual(llm.same_tier(Provider("ANTHROPIC", ["claude-haiku-5-5"]), "claude-haiku-5-5"), "claude-haiku-5-5")


if __name__ == "__main__":
    unittest.main()
