import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime.tasks import TaskLoop


def pm_loop() -> TaskLoop:
    loop = TaskLoop.__new__(TaskLoop)
    loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "name": "Steve", "role": "PROJECT_MANAGER"}, lark_say=mock.Mock(), slack_say=mock.Mock())
    loop.platform = mock.Mock()
    loop.log = lambda _: None
    loop.tell_owner = mock.Mock()
    loop.send = mock.Mock()
    return loop


class TeamBusinessStaysInTheTeamTest(unittest.TestCase):
    """Reviews, reopens and who does what are never told in the chat a request came from: the requester is outside the team."""

    def test_an_internal_notice_on_a_chat_task_goes_to_the_owner(self) -> None:
        loop = pm_loop()
        task = {"id": "order", "createdByAgentId": "pm", "larkThread": {"chatId": "oc_1", "rootId": "om_1"}}
        loop.report_up(task, "Escalation: Peter's work item was reopened 2 times", internal=True)
        loop.agent.lark_say.assert_not_called()
        loop.tell_owner.assert_called_once()
        loop.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_an_internal_notice_goes_to_the_agent_that_gave_the_task(self) -> None:
        loop = pm_loop()
        loop.report_up({"id": "order", "createdByAgentId": "sec", "slackThread": {"channel": "C1", "ts": "1"}}, "Escalation", internal=True)
        loop.agent.slack_say.assert_not_called()
        self.assertEqual(loop.send.call_args.args[0], "sec")

    def test_the_requester_still_hears_what_is_theirs(self) -> None:
        loop = pm_loop()
        loop.report_up({"id": "order", "createdByAgentId": "pm", "larkThread": {"chatId": "oc_1", "rootId": "om_1"}}, "The deadline looks tight")
        loop.agent.lark_say.assert_called_once()


class IntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.loop = pm_loop()
        self.loop.engineers = mock.Mock(return_value=[{"id": "e1", "name": "Peter"}])
        self.loop.seal = mock.Mock(return_value={})
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"id": "integration"} if method == "POST" else {}
        self.order = {"summary": "Report the features worked on", "outcome": ["Each feature's status is read from the task records", "The report is posted on Lark"], "context": ""}

    def test_the_engineer_is_given_only_the_combining(self) -> None:
        part = {"by": "Luna", "content": {"summary": "a"}, "handIn": {"deliverables": [{"name": "a.py", "content": "x"}]}}
        self.loop.integrate({"id": "order"}, "lease", self.order, [part, {**part, "by": "Peter"}])
        content = self.loop.seal.call_args.args[0]
        self.assertTrue(content["integration"])
        self.assertNotIn("The report is posted on Lark", content["outcome"])
        self.assertIn("The report is posted on Lark", content["context"])

    def test_a_failed_integration_is_not_handed_out_again(self) -> None:
        delivered = {"by": "Luna", "task": {"id": "a"}, "content": {"summary": "a"}, "handIn": {"deliverables": [{"name": "a.py"}], "evidence": []}}
        children = [{"id": "a", "status": "DONE"}, {"id": "b", "status": "DONE"}, {"id": "i", "status": "FAILED"}]
        self.loop.handins = mock.Mock(return_value=[delivered, {**delivered, "task": {"id": "b"}}])
        self.loop.summary_of = mock.Mock(return_value="Integrate the parts (Peter)")
        self.loop.is_integration = mock.Mock(side_effect=lambda child: child["id"] == "i")
        self.loop.integrate = mock.Mock()
        self.loop.own_of = mock.Mock(return_value=None)
        self.loop.hand_in = mock.Mock()
        self.loop.provider = mock.Mock()
        self.loop.system = mock.Mock(return_value="")
        self.loop.spend = mock.Mock()
        written = {"evidence": [{"criterion": 0, "evidence": "not met", "parts": [0]}, {"criterion": 1, "evidence": "not met", "parts": [0]}]}
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(written, 0.0)), mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.complete_parent({"id": "order", "level": "ORDER"}, "lease", self.order, children)
        self.loop.integrate.assert_not_called()
        self.loop.hand_in.assert_called_once()
        self.assertIn("Integrate the parts", self.loop.hand_in.call_args.args[3]["deviations"])


if __name__ == "__main__":
    unittest.main()
