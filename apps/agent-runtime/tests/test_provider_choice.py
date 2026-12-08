import unittest
from unittest import mock

from agent_runtime import main as main_module
from agent_runtime.llm import ModelError, OutOfCredit, Provider
from agent_runtime.main import Agent


def agent_with(*providers: Provider) -> Agent:
    agent = Agent.__new__(Agent)
    agent.providers = list(providers)
    agent.out_of_credit = {}
    agent.rate_limited = set()
    agent.credit_told = False
    return agent


class ProviderChoiceTest(unittest.TestCase):
    """The company's order of use: a provider without models is never chosen; one rate limited or out of credit is set
    aside for a few minutes, then calls start from the first again."""

    def test_a_provider_without_models_is_skipped(self) -> None:
        agent = agent_with(Provider("OPENAI", [], key="sk-oa"), Provider("ANTHROPIC", ["claude-haiku-5-5"], key="sk-ant"))
        self.assertEqual(agent.provider().type, "ANTHROPIC")

    def test_no_provider_with_models_says_so(self) -> None:
        agent = agent_with(Provider("OPENAI", [], key="sk-oa"))
        with self.assertRaises(ModelError) as caught:
            agent.provider()
        self.assertNotIsInstance(caught.exception, OutOfCredit)
        self.assertIn("allowed model", str(caught.exception))

    def test_rate_limited_is_set_aside_then_the_first_again(self) -> None:
        openai, anthropic = Provider("OPENAI", ["gpt-5-mini"], key="sk-oa"), Provider("ANTHROPIC", ["claude-haiku-5-5"], key="sk-ant")
        agent = agent_with(openai, anthropic)
        now = 1_000_000.0
        with mock.patch.object(main_module.time, "time", return_value=now):
            self.assertIs(agent.next_provider(openai, True), anthropic)
            self.assertEqual(agent.provider().type, "ANTHROPIC")
        with mock.patch.object(main_module.time, "time", return_value=now + main_module.PROVIDER_ASIDE_S - 1):
            self.assertEqual(agent.provider().type, "ANTHROPIC")
        with mock.patch.object(main_module.time, "time", return_value=now + main_module.PROVIDER_ASIDE_S + 1):
            self.assertEqual(agent.provider().type, "OPENAI")

    def test_rate_limited_everywhere_doesnt_tell_the_owner_credit_ran_out(self) -> None:
        openai = Provider("OPENAI", ["gpt-5-mini"], key="sk-oa")
        agent = agent_with(openai)
        with mock.patch.object(Agent, "credit_ran_out") as told:
            self.assertIsNone(agent.next_provider(openai, True))
        told.assert_not_called()
        with self.assertRaises(ModelError) as caught:
            agent.provider()
        self.assertNotIsInstance(caught.exception, OutOfCredit)

    def test_out_of_credit_everywhere_tells_the_owner(self) -> None:
        openai = Provider("OPENAI", ["gpt-5-mini"], key="sk-oa")
        agent = agent_with(openai)
        with mock.patch.object(Agent, "credit_ran_out") as told:
            self.assertIsNone(agent.next_provider(openai, False))
        told.assert_called_once()
        #-- a call made while every provider is set aside tells too (once: credit_ran_out keeps it to one)
        with mock.patch.object(Agent, "credit_ran_out") as told, self.assertRaises(OutOfCredit):
            agent.provider()
        told.assert_called_once()


if __name__ == "__main__":
    unittest.main()
