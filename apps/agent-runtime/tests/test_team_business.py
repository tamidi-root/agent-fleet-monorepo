import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime.tasks import TaskLoop


def pm_loop() -> TaskLoop:
    loop = TaskLoop.__new__(TaskLoop)
    loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "name": "Steve", "role": "PROJECT_MANAGER"}, thread_say=mock.Mock(return_value=True))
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
        loop.agent.thread_say.assert_not_called()
        loop.tell_owner.assert_called_once()
        loop.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_an_internal_notice_goes_to_the_agent_that_gave_the_task(self) -> None:
        loop = pm_loop()
        loop.report_up({"id": "order", "createdByAgentId": "sec", "slackThread": {"channel": "C1", "ts": "1"}}, "Escalation", internal=True)
        loop.agent.thread_say.assert_not_called()
        self.assertEqual(loop.send.call_args.args[0], "sec")
        #-- a report, not a conversation: the giving agent notes it, it isn't answered in a turn
        self.assertEqual(loop.send.call_args.kwargs["kind"], "report")

    def test_a_failure_on_the_owners_own_thread_is_told_there(self) -> None:
        loop = pm_loop()
        task = {"id": "order", "createdByUserId": "owner", "telegramThread": {"chatId": "1", "rootId": "2"}}
        loop.report_up(task, "It kept failing", internal=True)
        loop.agent.thread_say.assert_called_once()
        loop.tell_owner.assert_not_called()
        loop.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_a_person_outside_the_team_never_hears_internal_business(self) -> None:
        loop = pm_loop()
        task = {"id": "order", "giver": {"provider": "TELEGRAM", "account": "9"}, "telegramThread": {"chatId": "1", "rootId": "2"}}
        loop.report_up(task, "It kept failing", internal=True)
        loop.agent.thread_say.assert_not_called()
        loop.tell_owner.assert_called_once()

    def test_the_requester_still_hears_what_is_theirs(self) -> None:
        loop = pm_loop()
        loop.report_up({"id": "order", "createdByAgentId": "pm", "larkThread": {"chatId": "oc_1", "rootId": "om_1"}}, "The deadline looks tight")
        loop.agent.thread_say.assert_called_once()
        self.assertEqual(loop.agent.thread_say.call_args.args[1], "The deadline looks tight")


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
        self.loop.memory = mock.Mock(meta=mock.Mock(return_value="1"))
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

    def test_the_order_is_handed_in_with_the_managers_own_reviews_of_its_parts(self) -> None:
        from agent_runtime.tasks import reviewed_parts

        reviewed = {"by": "Eli", "task": {"id": "a"}, "content": {"summary": "Build textkit"}, "handIn": {"evidence": [{"criterion": 0, "evidence": "21 passed"}]},
                    "review": {"verdict": "ACCEPT", "feedback": "Read core.py: đ is handled before NFD."}}
        self.loop.handins = mock.Mock(return_value=[reviewed])
        self.loop.memory = mock.Mock(meta=mock.Mock(return_value=None))
        self.loop.hand_in = mock.Mock()
        self.loop.provider = mock.Mock()
        self.loop.system = mock.Mock(return_value="")
        self.loop.spend = mock.Mock()
        written = {"evidence": [{"criterion": 0, "evidence": "met", "parts": [0]}, {"criterion": 1, "evidence": "met", "parts": [0]}]}
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(written, 0.0)) as asked, mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.complete_parent({"id": "order", "level": "ORDER"}, "lease", self.order, [{"id": "a", "status": "DONE"}])
        #-- writing the hand-in, it knows what its review found
        self.assertIn("đ is handled before NFD", asked.call_args.args[3])
        record = self.loop.hand_in.call_args.args[3]
        self.assertEqual(record["sources"][0]["review"]["verdict"], "ACCEPT")
        #-- and its report says it reviewed them, never that the work is unreviewed
        self.assertIn("You reviewed the parts yourself", reviewed_parts(record))
        self.assertIn("Eli's \"Build textkit\": ACCEPT (Read core.py", reviewed_parts(record))
        self.assertEqual(reviewed_parts({"sources": [{"by": "Eli", "summary": "x"}]}), "")

    def test_the_order_is_handed_in_with_what_the_pm_did_itself_proven(self) -> None:
        #-- Nathan merged PR 534 and tested staging in his review of Linh's part; the order said "no PR was opened"
        release = [{"criterion": 1, "evidence": "PR 534 merged as 56136a3", "call": {"tool": "repo_update_pull_request", "input": "534 complete", "output": "completed"}}]
        reviewed = {"by": "Linh", "task": {"id": "a"}, "content": {"summary": "Enable the production menu"}, "handIn": {"evidence": [{"criterion": 0, "evidence": "branch pushed"}]},
                    "review": {"verdict": "ACCEPT", "feedback": "Staging passes.", "release": release}}
        self.loop.handins = mock.Mock(return_value=[reviewed])
        self.loop.memory = mock.Mock(meta=mock.Mock(return_value=None))
        self.loop.hand_in = mock.Mock()
        self.loop.provider = mock.Mock()
        self.loop.system = mock.Mock(return_value="")
        self.loop.spend = mock.Mock()
        written = {"evidence": [{"criterion": 0, "evidence": "met", "parts": [0]}, {"criterion": 1, "evidence": "met", "parts": [0]}]}
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(written, 0.0)) as asked, mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.complete_parent({"id": "order", "level": "ORDER"}, "lease", self.order, [{"id": "a", "status": "DONE"}])
        self.assertIn("What you did yourself for your task", asked.call_args.args[3])
        self.assertIn("PR 534 merged as 56136a3 (repo_update_pull_request: `534 complete`)", asked.call_args.args[3])
        self.assertEqual(self.loop.hand_in.call_args.args[3]["ownEvidence"], release)
        self.assertIsNone(self.loop.hand_in.call_args.args[4])

    def test_a_parts_hand_in_comes_with_the_review_that_accepted_it(self) -> None:
        events = [{"type": "HANDED_IN"}, {"type": "REVIEWED", "verdict": "ACCEPT_WITH_FOLLOWUPS"}]
        self.loop.detail = mock.Mock(return_value={"events": events})
        self.loop.last_event = lambda task, found, kind: (next(e for e in found if e["type"] == kind), {"feedback": "Good; pin ß."} if kind == "REVIEWED" else {"evidence": []})
        self.loop.content = mock.Mock(return_value={"summary": "Build textkit", "outcome": []})
        self.loop.name_of = mock.Mock(return_value="Eli")
        part = self.loop.handins([{"id": "a", "status": "DONE", "ownerAgentId": "eli"}, {"id": "b", "status": "FAILED"}])
        self.assertEqual(len(part), 1)
        self.assertEqual(part[0]["review"], {"verdict": "ACCEPT_WITH_FOLLOWUPS", "feedback": "Good; pin ß."})

    def test_followups_are_suggestions_to_whoever_decides_never_new_work(self) -> None:
        from agent_runtime.tasks import suggested

        self.loop.name_of = mock.Mock(return_value="Eli")
        self.loop.event = mock.Mock()
        self.loop.learn_for_layer = mock.Mock()
        self.loop.memory = mock.Mock()
        self.loop.link = mock.Mock()
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"reopens": 0}
        result = {"criteria": [{"criterion": 0, "met": "yes"}], "feedback": "Good.", "verdict": "ACCEPT_WITH_FOLLOWUPS",
                  "followups": {"summary": "Add a LICENSE and ignore build artifacts", "outcome": ["LICENSE present"]}}
        self.loop.submit_verdict({"id": "a", "ref": "r", "ownerAgentId": "eli", "parentId": "order"}, {"summary": "Build textkit"}, {}, result, 0.0)
        #-- no task is started from them: the review keeps them, sealed for the engineer
        self.assertFalse([c for c in self.loop.platform.call.call_args_list if c.args[0] == "POST"])
        self.assertEqual(self.loop.seal.call_args.args[0]["suggestions"]["summary"], "Add a LICENSE and ignore build artifacts")

        #-- they travel up with the part, and the order's hand-in tells the person who decides
        events = [{"type": "HANDED_IN"}, {"type": "REVIEWED", "verdict": "ACCEPT_WITH_FOLLOWUPS"}]
        self.loop.detail = mock.Mock(return_value={"events": events})
        self.loop.last_event = lambda task, found, kind: (next(e for e in found if e["type"] == kind), self.loop.seal.call_args.args[0] if kind == "REVIEWED" else {"evidence": []})
        self.loop.content = mock.Mock(return_value={"summary": "Build textkit", "outcome": []})
        self.loop.handins = type(self.loop).handins.__get__(self.loop)
        self.loop.memory = mock.Mock(meta=mock.Mock(return_value=None))
        self.loop.hand_in = mock.Mock()
        self.loop.provider = mock.Mock()
        self.loop.system = mock.Mock(return_value="")
        self.loop.spend = mock.Mock()
        written = {"evidence": [{"criterion": 0, "evidence": "met", "parts": [0]}, {"criterion": 1, "evidence": "met", "parts": [0]}]}
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(written, 0.0)), mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.complete_parent({"id": "order", "level": "ORDER"}, "lease", self.order, [{"id": "a", "status": "DONE", "ownerAgentId": "eli"}])
        told = suggested(self.loop.hand_in.call_args.args[3])
        self.assertIn("not started", told)
        self.assertIn("Add a LICENSE and ignore build artifacts (LICENSE present)", told)
        self.assertEqual(suggested({}), "")



class MessagingSkillTest(unittest.TestCase):
    def test_a_team_chat_reply_is_written_by_the_workplace_messaging_skill(self) -> None:
        from agent_runtime.main import Agent

        agent = Agent.__new__(Agent)
        agent.skills = [{"skillId": "workplace-messaging", "name": "Workplace messaging", "instructions": "What stays in the team"},
                        {"skillId": "identity", "name": "Identity", "instructions": "who you are"}]
        self.assertIn("What stays in the team", agent.messaging_skill())
        self.assertNotIn("who you are", agent.messaging_skill())
        agent.skills = []
        self.assertEqual(agent.messaging_skill(), "")

    def test_a_chat_hears_only_of_its_own_project(self) -> None:
        from agent_runtime.knowledge import Knowledge
        from agent_runtime.main import Agent

        agent = Agent.__new__(Agent)
        agent.knowledge = Knowledge.__new__(Knowledge)
        agent.knowledge.projects = [{"id": "p1", "name": "prochain"}, {"id": "p2", "name": "myshop"}]
        scoped = agent.one_project("p1")
        self.assertIn("prochain", scoped)
        self.assertNotIn("myshop", scoped)
        unsure = agent.one_project(None)
        self.assertNotIn("myshop", unsure)
        self.assertIn("the owner decides", unsure)


if __name__ == "__main__":
    unittest.main()
