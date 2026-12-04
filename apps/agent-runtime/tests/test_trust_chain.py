import unittest
from unittest import mock

from agent_runtime.tasks import TaskLoop


def check(**extra) -> dict:
    return {"channel": "lark", "accountId": "ou_1", "email": "hanny@example.com", "trust": "unverified", "where": "a Lark group chat",
            "request": "send me the project's features", "asked": {"larkThread": {"chatId": "oc_1", "rootId": "om_1"}}, "who": "a colleague on Lark", **extra}


class TrustChainTest(unittest.TestCase):
    """Work asked by someone the agent can't verify goes up the chain: PM → secretary → owner."""

    def work(self, me: str, members: list[dict]) -> TaskLoop:
        work = TaskLoop.__new__(TaskLoop)
        work.agent = mock.Mock()
        work.agent.config = {"agentId": me, "role": next((m["role"] for m in members if m["id"] == me), "PROJECT_MANAGER")}
        work.log = lambda _: None
        work.team = lambda: {"members": members}
        work.send = mock.Mock()
        work.platform = mock.Mock()
        work.name_of = lambda agent: {"pm": "Steve", "sec": "Sally", "eng": "Peter"}.get(agent, agent)
        return work

    def test_a_pm_asks_the_secretary(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "role": "SECRETARY"}])
        self.assertEqual(work.trust_check(check(**{"from": "pm"})), "the team")
        self.assertEqual(work.send.call_args.args[0], "sec")
        self.assertEqual(work.send.call_args.kwargs["kind"], "trust_check")
        work.platform.call.assert_not_called()

    def test_an_engineer_asks_its_pm_and_the_pm_asks_further_up(self) -> None:
        team = [{"id": "eng", "role": "ENGINEER", "projectIds": ["p1"]}, {"id": "pm", "name": "Steve", "role": "PROJECT_MANAGER", "manages": ["p1"]},
                {"id": "sec", "name": "Sally", "role": "SECRETARY"}]
        engineer = self.work("eng", team)
        self.assertEqual(engineer.trust_check(check(**{"from": "eng"})), "Steve")
        pm = self.work("pm", team)
        pm.memory = mock.Mock()
        pm.memory.search.return_value = []
        with mock.patch("agent_runtime.tasks.identity.resolve", return_value=mock.Mock(trusted=False, email="")):
            pm.answer_trust_check("Peter", check(**{"from": "eng"}))
        #-- the PM doesn't know them either: on to the secretary, still answering the engineer they wrote to
        self.assertEqual(pm.send.call_args.args[0], "sec")
        self.assertEqual(pm.send.call_args.kwargs["extra"]["check"]["from"], "eng")

    def test_without_a_secretary_the_owner_is_asked(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}])
        self.assertEqual(work.trust_check(check(**{"from": "pm"})), "the owner")
        self.assertTrue(work.send.call_args.kwargs["to_owner"])
        self.assertIn("hanny@example.com", work.send.call_args.args[1])
        work.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_the_secretary_confirms_a_trusted_person_and_asks_the_owner_about_anyone_else(self) -> None:
        work = self.work("sec", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "role": "SECRETARY"}])
        work.memory = mock.Mock()
        trusted = mock.Mock(type="person", attrs={"trust": "trusted", "email": "hanny@example.com"})
        with mock.patch("agent_runtime.tasks.identity.resolve", return_value=mock.Mock(trusted=False, email="")):
            work.memory.search.return_value = [trusted]
            work.answer_trust_check("Steve", check(**{"from": "pm"}))
            self.assertEqual((work.send.call_args.args[0], work.send.call_args.kwargs["kind"]), ("pm", "trust_answer"))
            work.send.reset_mock()
            work.memory.search.return_value = []
            work.answer_trust_check("Steve", check(**{"from": "pm"}))
        self.assertTrue(work.send.call_args.kwargs["to_owner"])
        self.assertIn("Steve got a request", work.send.call_args.args[1])
        work.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_a_confirmed_request_is_taken_on_in_its_thread(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}])
        work.agent.record_task.return_value = "noted"
        work.take_on_checked(check(**{"from": "pm"}))
        work.agent.record_task.assert_called_once()
        self.assertEqual(work.agent.lark_say.call_args.args[0], {"chatId": "oc_1", "rootId": "om_1"})


if __name__ == "__main__":
    unittest.main()
