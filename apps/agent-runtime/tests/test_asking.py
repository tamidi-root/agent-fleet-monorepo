import json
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
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "role": "PROJECT_MANAGER"}, lark_say=mock.Mock(), slack_say=mock.Mock(),
                                     ask=mock.Mock(return_value={"answers": 0}))
        loop.memory = self.memory
        loop.log = lambda _: None
        loop.tell_owner = mock.Mock()
        loop.seal = mock.Mock(return_value={"sealed": True})
        loop.platform = mock.Mock()
        loop.platform.call.side_effect = lambda method, path, body=None: {"id": "help1"} if method == "POST" else {}
        loop.name_of = lambda agent: {"sec": "Sally"}.get(agent, agent)
        self.loop = loop
        self.content = {"summary": "Report the features worked on", "outcome": ["A short report"]}

    def posted(self) -> dict:
        return next(call.args[2] for call in self.loop.platform.call.call_args_list if call.args[0] == "POST")

    def test_the_owner_is_asked_on_the_channel_they_last_used_and_the_task_waits(self) -> None:
        where = {"chatId": "oc_dm", "rootId": "om_9", "connector": "lk"}
        self.loop.note_channel("owner", "console")
        self.loop.note_channel("owner", "lark", where)
        self.loop.ask_person({"id": "order", "projectId": "p1"}, "lease", self.content, "Which project: prochain?")
        self.assertEqual(self.loop.agent.lark_say.call_args.args[0], where)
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
        self.loop.ask_person({"id": "order", "larkThread": thread}, "lease", self.content, "Which project?")
        self.assertEqual(self.loop.agent.lark_say.call_args.args[0], thread)
        self.assertEqual(self.loop.asks()[0]["who"], "thread")

    def test_the_answer_on_any_channel_closes_the_question_and_the_work_goes_on(self) -> None:
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which project?")
        note = self.loop.answered_by("owner", "prochain")
        self.assertIn("answers your question", note)
        self.loop.platform.call.assert_any_call("PUT", "/agent-runtime/tasks/help1", {"status": "DONE", "outputs": {"sealed": True}})
        self.assertEqual(self.loop.seal.call_args.args[0], {"answer": "prochain"})
        self.assertEqual(self.loop.asks(), [])
        #-- nothing left to answer: a later message is just a message
        self.assertEqual(self.loop.answered_by("owner", "thanks"), "")

    def test_a_message_that_answers_nothing_leaves_the_question_open(self) -> None:
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which project?")
        self.loop.agent.ask.return_value = {"answers": None}
        self.assertEqual(self.loop.answered_by("owner", "how is Peter doing?"), "")
        self.assertEqual(len(self.loop.asks()), 1)

    def test_only_the_thread_it_was_asked_in_answers_a_chat_question(self) -> None:
        self.loop.ask_person({"id": "order", "slackThread": {"channel": "C1", "threadTs": "1.0"}}, "lease", self.content, "Which project?")
        self.assertEqual(self.loop.answered_by("hanny@kmc.vn", "prochain", {"slackThread": {"channel": "C2", "threadTs": "9.0"}}), "")
        self.assertIn("answers", self.loop.answered_by("hanny@kmc.vn", "prochain", {"slackThread": {"channel": "C1", "threadTs": "1.0"}}))

    def test_an_agent_giver_still_gets_a_question_task(self) -> None:
        self.loop.ask_giver({"id": "order", "createdByAgentId": "sec"}, "lease", self.content, "Which project?")
        self.assertEqual((self.posted()["kind"], self.posted()["ownerAgentId"]), ("QUESTION", "sec"))


class OrderTest(AskingTest):
    def handle(self, kind: dict) -> None:
        self.loop.cfg_role = "PROJECT_MANAGER"
        self.loop.should_delegate = mock.Mock(return_value=True)
        self.loop.delegate, self.loop.do, self.loop.ask_giver = mock.Mock(), mock.Mock(), mock.Mock()
        with mock.patch("agent_runtime.tasks.complete_json", return_value=(kind, 0.0)), mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.provider, self.loop.system, self.loop.spend = mock.Mock(), mock.Mock(return_value=""), mock.Mock()
            found, need = self.loop.kind_of_work({"id": "order"}, self.content, [])
        if found == "person":
            self.loop.ask_giver({"id": "order"}, "lease", self.content, need)
        elif found == "code":
            self.loop.delegate()
        else:
            self.loop.do()

    def test_a_managers_own_work_is_never_given_to_engineers(self) -> None:
        self.handle({"kind": "mine", "why": "a report from the board"})
        self.loop.do.assert_called_once()
        self.loop.delegate.assert_not_called()

    def test_what_only_a_person_can_do_is_asked_never_scripted(self) -> None:
        self.handle({"kind": "person", "why": "the Lark admin console", "ask": "Please add the scopes in the Lark admin console and publish."})
        self.assertIn("admin console", self.loop.ask_giver.call_args.args[3])
        self.loop.delegate.assert_not_called()

    def test_code_goes_to_the_engineers(self) -> None:
        self.handle({"kind": "code", "why": "a feature"})
        self.loop.delegate.assert_called_once()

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
