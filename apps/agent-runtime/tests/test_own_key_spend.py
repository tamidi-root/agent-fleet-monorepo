import types
import unittest
from unittest import mock

from agent_runtime import llm, main, model_adapters
from agent_runtime.embedding import ProviderEmbedder
from agent_runtime.llm import Provider

OPENAI_ANSWER = {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1000, "completion_tokens": 100}}
ANSWER = {"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": {"input_tokens": 1000, "output_tokens": 100}}


class OwnKeySpendTest(unittest.TestCase):
    """Calls on the company's own keys are counted by part for the agent's report; Platform tokens calls aren't (the
    platform reads those from its LiteLLM)."""

    def setUp(self) -> None:
        llm.take_own_spend()

    def test_own_key_calls_are_counted_by_part(self) -> None:
        anthropic = Provider("ANTHROPIC", ["claude-haiku-5-5"], key="sk-ant")
        with mock.patch.object(model_adapters, "post", return_value=ANSWER):
            reply = llm.complete(anthropic, "claude-haiku-5-5", "rules", [], "hi")
        self.assertEqual(llm.take_own_spend(), {"chat": reply.cost_usd})
        self.assertGreater(reply.cost_usd, 0)

    def test_platform_tokens_calls_are_not(self) -> None:
        platform = Provider("PLATFORM", ["claude-haiku-5-5"], key="sk-agent", base_url="https://gw")
        with mock.patch.object(model_adapters, "post", return_value=OPENAI_ANSWER):
            llm.complete(platform, "claude-haiku-5-5", "rules", [], "hi")
        self.assertEqual(llm.take_own_spend(), {})

    def test_the_provider_that_answered_counts(self) -> None:
        platform = Provider("PLATFORM", ["claude-haiku-5-5"], key="sk-agent", base_url="https://gw")
        anthropic = Provider("ANTHROPIC", ["claude-haiku-5-5"], key="sk-ant")

        def post(url, headers, body):
            if "gw" in url:
                raise model_adapters.ModelError('422: {"error": {"type": "budget_exceeded"}}')
            return ANSWER

        with mock.patch.object(model_adapters, "post", side_effect=post), mock.patch.object(llm, "next_provider", lambda provider, limited: anthropic):
            reply = llm.complete(platform, "claude-haiku-5-5", "rules", [], "hi")
        self.assertEqual(llm.take_own_spend(), {"chat": reply.cost_usd})

    def test_embeddings_are_memory(self) -> None:
        embedder = ProviderEmbedder("OPENAI", "text-embedding-3-small", 2, "sk", None, lambda usd: None)
        response = types.SimpleNamespace(data=[{"embedding": [1.0, 0.0]}], usage=types.SimpleNamespace(prompt_tokens=1_000_000))
        with mock.patch.object(ProviderEmbedder, "call", return_value=response):
            embedder.embed(["hello"])
        self.assertEqual(list(llm.take_own_spend()), ["memory"])

    def test_the_report_sends_it_in_micro_usd_and_keeps_it_when_it_fails(self) -> None:
        llm.note_spend("OPENAI", "task", 0.0123)
        agent = types.SimpleNamespace(status_at=0.0, spend_usd=0.0, platform=mock.Mock())
        agent.platform.call.side_effect = RuntimeError("offline")
        with self.assertRaises(RuntimeError):
            main.Agent.report(agent)
        agent.platform.call.side_effect = None
        main.Agent.report(agent)
        body = agent.platform.call.call_args.args[2]
        self.assertEqual(body["ownKeySpend"], {"task": 12300})
        self.assertEqual(llm.take_own_spend(), {})


if __name__ == "__main__":
    unittest.main()
