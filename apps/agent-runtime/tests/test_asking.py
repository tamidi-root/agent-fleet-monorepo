import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity
from agent_runtime.memory import Memory
from agent_runtime.tasks import MAX_WORK_ITEMS, TaskLoop


class AskingTest(unittest.TestCase):
    """Unclear work waits for its giver's answer, asked where they can be reached; nothing starts on assumptions."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Steve", "role": "PROJECT_MANAGER", "email": "steve@tamidi.com"}, {"id": "u1", "name": "Thong", "emails": ["thong@tamidi.com"]})
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "role": "PROJECT_MANAGER"}, thread_say=mock.Mock(return_value=True))
        loop.memory = self.memory
        loop.log = lambda _: None
        loop.tell_owner = mock.Mock()
        loop.seal = mock.Mock(return_value={"sealed": True})
        loop.platform = mock.Mock()
        loop.platform.call.side_effect = lambda method, path, body=None: {"id": "help1"} if method == "POST" else {}
        loop.name_of = lambda agent: {"sec": "Sally"}.get(agent, agent)
        loop.member = lambda agent: {"sec": {"id": "sec", "email": "sally@tamidi.com"}}.get(agent)
        self.loop = loop
        self.content = {"summary": "Report the features worked on", "outcome": ["A short report"]}

    def posted(self) -> dict:
        return next(call.args[2] for call in self.loop.platform.call.call_args_list if call.args[0] == "POST")

    def test_the_owner_is_asked_on_the_channel_they_last_used_and_the_task_waits(self) -> None:
        where = {"chatId": "oc_dm", "rootId": "om_9", "connector": "lk"}
        self.loop.note_channel("owner", "console")
        self.loop.note_channel("owner", "lark", where)
        self.loop.ask_person({"id": "order", "projectId": "p1"}, "lease", self.content, "Which project: prochain?")
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], {"larkThread": where})
        self.loop.tell_owner.assert_not_called()
        help_task = self.posted()
        self.assertEqual((help_task["kind"], help_task["blocks"]), ("HELP", {"taskId": "order", "leaseToken": "lease"}))
        self.assertEqual(self.loop.asks()[0]["who"], "owner")

    def test_the_owners_preferred_channel_comes_first(self) -> None:
        where = {"channel": "D1", "threadTs": "1.0", "connector": "sl"}
        self.loop.note_channel("owner", "slack", where)
        self.loop.note_channel("owner", "console")
        self.assertEqual(self.loop.reach_of("owner"), ("console", {}))
        identity.link_person(self.memory, None, "thong@tamidi.com")
        person = identity.person_of(self.memory, "thong@tamidi.com")
        self.memory.upsert("person", person.title, person.summary, 0.9, "runtime", attrs={"preferred_channel": "slack"}, scope="company")
        self.assertEqual(self.loop.reach_of("owner"), ("slack", where))

    def test_a_chat_request_is_asked_in_its_thread(self) -> None:
        thread = {"chatId": "oc_1", "rootId": "om_1", "connector": "lk"}
        task = {"id": "order", "larkThread": thread, "giver": {"provider": "lark", "account": "ou_9", "email": "hanny@kmc.vn"}}
        self.loop.ask_person(task, "lease", self.content, "Which project?")
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], {"larkThread": thread})
        asked = self.loop.asks()[0]
        #-- triage knows the answer by who they are and the thread it may come in
        self.assertEqual((asked["who"], asked["sender"], asked["thread"]), ("thread", "hanny@kmc.vn", "lark:oc_1:om_1"))
        self.assertIn("lark:oc_1:om_1", asked["refs"])

    def test_an_email_request_is_asked_in_its_email_thread(self) -> None:
        task = {"id": "order", "emailThread": {"messageId": "<m1@kmc.vn>"}, "giver": {"provider": "email", "account": "hanny@kmc.vn", "email": "hanny@kmc.vn"}}
        self.loop.ask_person(task, "lease", self.content, "Which project?")
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], {"emailThread": {"messageId": "<m1@kmc.vn>"}})
        self.assertEqual(self.loop.asks()[0]["thread"], "email:<m1@kmc.vn>")

    def test_the_answer_closes_the_question_and_the_work_goes_on(self) -> None:
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which project?")
        asked = self.loop.asks()[0]
        self.assertEqual(asked["sender"], "owner")
        note = self.loop.answer_ask(asked, "prochain", "the owner")
        self.assertIn("answers your question", note)
        self.loop.platform.call.assert_any_call("PUT", "/agent-runtime/tasks/help1", {"status": "DONE", "outputs": {"sealed": True}})
        self.assertEqual(self.loop.seal.call_args.args[0], {"answer": "prochain"})
        self.assertEqual(self.loop.asks(), [])

    def test_open_questions_are_sessions_triage_can_route_to(self) -> None:
        self.loop.running = None
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which project?")
        sessions = self.loop.work_sessions()
        self.assertEqual([(s.kind, s.sender) for s in sessions], [("question", "owner")])
        self.assertIn("Which project?", sessions[0].summary)
        self.assertEqual(sessions[0].target["help"], "help1")

    def test_an_answer_that_cant_be_passed_on_leaves_the_question_open(self) -> None:
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which project?")
        from agent_runtime.platform import PlatformError

        self.loop.platform.call.side_effect = PlatformError(500, "X", "down")
        self.assertEqual(self.loop.answer_ask(self.loop.asks()[0], "prochain", "the owner"), "")
        self.assertEqual(len(self.loop.asks()), 1)

    def test_an_agent_giver_still_gets_a_question_task(self) -> None:
        self.loop.ask_giver({"id": "order", "createdByAgentId": "sec"}, "lease", self.content, "Which project?")
        self.assertEqual((self.posted()["kind"], self.posted()["ownerAgentId"]), ("QUESTION", "sec"))


class OrderTest(AskingTest):
    def test_an_order_stops_at_the_ceiling_and_its_giver_decides(self) -> None:
        self.loop.ask_giver = mock.Mock()
        children = [{"id": str(i), "status": "FAILED"} for i in range(MAX_WORK_ITEMS)]
        self.assertTrue(self.loop.at_ceiling({"id": "order"}, "lease", self.content, children))
        self.assertIn(f"{MAX_WORK_ITEMS} work items ({MAX_WORK_ITEMS} failed)", self.loop.ask_giver.call_args.args[3])
        self.assertFalse(self.loop.at_ceiling({"id": "order"}, "lease", self.content, children[:2]))

    def test_parts_are_combined_only_when_the_plan_said_so(self) -> None:
        delivered = {"by": "Luna", "task": {"id": "a"}, "content": {"summary": "a"}, "handIn": {"deliverables": [{"name": "a.py"}], "evidence": []}}
        self.loop.handins = mock.Mock(return_value=[delivered, {**delivered, "task": {"id": "b"}}])
        self.loop.summary_of, self.loop.is_integration = mock.Mock(return_value=""), mock.Mock(return_value=False)
        self.loop.integrate, self.loop.hand_in, self.loop.own_of = mock.Mock(), mock.Mock(), mock.Mock(return_value=None)
        self.loop.provider, self.loop.system, self.loop.spend = mock.Mock(), mock.Mock(return_value=""), mock.Mock()
        written = {"evidence": [{"criterion": 0, "evidence": "report_check passes", "parts": [0]}]}
        children = [{"id": "a", "status": "DONE"}, {"id": "b", "status": "DONE"}]
        self.memory.set_meta("combine:order", "0")
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(written, 0.0)), mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.complete_parent({"id": "order"}, "lease", self.content, children)
        self.loop.integrate.assert_not_called()
        self.loop.hand_in.assert_called_once()
        self.memory.set_meta("combine:order", "1")
        self.loop.complete_parent({"id": "order"}, "lease", self.content, children)
        self.loop.integrate.assert_called_once()


if __name__ == "__main__":
    unittest.main()
