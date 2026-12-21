import os
import tempfile
import time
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

    def test_a_question_reaching_the_owner_is_a_new_message_never_in_the_thread_they_last_wrote_in(self) -> None:
        #-- Mina asked about a PR review in the thread where the tenant owner had said "thanks" the day before
        old_thread = {"channel": "D1", "threadTs": "1765861920.1", "connector": "sl"}
        self.loop.note_channel("owner", "slack", old_thread)
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which plan?")
        call = self.loop.agent.thread_say.call_args
        self.assertEqual(call.args[0], {"slackThread": old_thread})
        self.assertEqual(call.kwargs["new"], "task:order")
        asked = self.loop.asks()[0]
        #-- a reply on the question goes on with the task's conversation, which triage knows the question by
        self.assertEqual((asked["thread"], asked["conversation"]), ("task:order", "task:order"))

    def test_a_jobs_task_asks_in_the_jobs_chat_conversation(self) -> None:
        #-- the job announced the review request as a new message: the question about it goes on with that conversation
        dm = {"channel": "D1", "threadTs": "1765861920.1", "connector": "sl"}
        self.loop.note_channel("owner", "slack", dm)
        self.memory.set_meta("report:order", '{"channel": "slack", "place": {"channel": "D1", "connector": "sl"}, "conversation": "job:j1"}')
        self.loop.ask_person({"id": "order"}, "lease", self.content, "Which plan?")
        call = self.loop.agent.thread_say.call_args
        self.assertEqual((call.args[0], call.kwargs["new"]), ({"slackThread": {"channel": "D1", "connector": "sl"}}, "job:j1"))
        self.assertEqual(self.loop.asks()[0]["thread"], "job:j1")
        #-- the reminder goes there too
        self.loop.agent.thread_say.reset_mock()
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"status": "BLOCKED"}
        self.loop.local_hour = lambda: 10
        self.loop.tend_asks(now=time.time() + 10 * 86400)
        self.assertEqual(self.loop.agent.thread_say.call_args.kwargs["new"], "job:j1")

    def test_an_alert_is_a_new_message_where_the_owner_is_reached_else_the_console(self) -> None:
        #-- Lisa's Google Chat sign-in was lost at night and nobody was told
        dm = {"channel": "D1", "threadTs": "9.0", "connector": "sl"}
        self.loop.note_channel("owner", "slack", dm)
        self.loop.alert_owner("The sign-in of the connector Google Chat was lost.")
        call = self.loop.agent.thread_say.call_args
        self.assertEqual((call.args[0], call.kwargs["new"]), ({"slackThread": dm}, "alerts"))
        self.loop.tell_owner.assert_not_called()
        #-- the chat couldn't be reached: the console chat
        self.loop.agent.thread_say.return_value = False
        self.loop.alert_owner("Again.")
        self.loop.tell_owner.assert_called_once_with("Again.")

    def test_the_owners_preferred_channel_comes_first(self) -> None:
        where = {"channel": "D1", "threadTs": "1.0", "connector": "sl"}
        self.loop.note_channel("owner", "slack", where)
        self.loop.note_channel("owner", "console")
        self.assertEqual(self.loop.reach_of("owner"), ("console", {}))
        identity.link_person(self.memory, None, "thong@tamidi.com")
        person = identity.person_of(self.memory, "thong@tamidi.com")
        self.memory.upsert("person", person.title, person.summary, 0.9, "runtime", attrs={"preferred_channel": "slack"}, scope="company")
        self.assertEqual(self.loop.reach_of("owner"), ("slack", where))

    def test_work_asked_for_in_the_console_is_asked_about_there_even_when_slack_is_preferred(self) -> None:
        #-- the owner gave Nathan an order in the console chat; his plan went to Slack, where they weren't looking
        self.loop.note_channel("owner", "slack", {"channel": "D1", "threadTs": "1.0", "connector": "sl"})
        identity.link_person(self.memory, None, "thong@tamidi.com")
        person = identity.person_of(self.memory, "thong@tamidi.com")
        self.memory.upsert("person", person.title, person.summary, 0.9, "runtime", attrs={"preferred_channel": "slack"}, scope="company")
        self.loop.ask_person({"id": "order", "createdByUserId": "u1", "fromMessageId": "m1"}, "lease", self.content, "My plan: … Go ahead?")
        self.loop.agent.thread_say.assert_not_called()
        self.assertIn("My plan", self.loop.tell_owner.call_args.args[0])
        asked = self.loop.asks()[0]
        self.assertEqual((asked["who"], asked["channel"], asked["thread"]), ("owner", "console", f"console:{self.loop.me}"))

    def test_a_chat_request_is_asked_in_its_thread(self) -> None:
        thread = {"chatId": "oc_1", "rootId": "om_1", "connector": "lk"}
        task = {"id": "order", "larkThread": thread, "giver": {"provider": "lark", "account": "ou_9", "email": "hanny@kmc.vn"}}
        self.loop.ask_person(task, "lease", self.content, "Which project?")
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], {"larkThread": thread})
        asked = self.loop.asks()[0]
        #-- triage knows the answer by who they are and the thread it may come in
        self.assertEqual((asked["who"], asked["sender"], asked["thread"]), ("thread", "hanny@kmc.vn", "lark:oc_1:om_1"))
        self.assertIn("lark:oc_1:om_1", asked["refs"])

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

    def test_a_manager_asks_one_level_down(self) -> None:
        members = [
            {"id": "sec", "name": "Sally", "role": "SECRETARY", "manages": [], "projectIds": [], "status": "AVAILABLE"},
            {"id": "pm", "name": "Steve", "role": "PROJECT_MANAGER", "manages": ["p1"], "projectIds": [], "status": "AVAILABLE"},
            {"id": "pm2", "name": "Nora", "role": "PROJECT_MANAGER", "manages": [], "projectIds": [], "status": "AVAILABLE"},
            {"id": "khoa", "name": "Khoa", "role": "ENGINEER", "manages": [], "projectIds": ["p1"], "status": "AVAILABLE"},
            {"id": "lan", "name": "Lan", "role": "ENGINEER", "manages": [], "projectIds": ["p2"], "status": "AVAILABLE"},
            {"id": "gone", "name": "Gone", "role": "ENGINEER", "manages": [], "projectIds": ["p1"], "status": "DELETED"},
        ]
        self.loop.team = lambda fresh=False: {"members": members, "keys": []}
        self.loop.agent.config = {"tenantId": "t", "agentId": "pm", "role": "PROJECT_MANAGER"}
        #-- a PM: the engineers on the task's project; none for work on no project
        self.assertEqual([m["id"] for m in self.loop.askable({"id": "w", "projectId": "p1"})], ["khoa"])
        self.assertEqual(self.loop.askable({"id": "w"}), [])
        #-- the secretary: the PMs who run a project, never an engineer
        self.loop.agent.config = {"tenantId": "t", "agentId": "sec", "role": "SECRETARY"}
        self.assertEqual([m["id"] for m in self.loop.askable({"id": "w"})], ["pm"])
        #-- an engineer asks no one below
        self.loop.agent.config = {"tenantId": "t", "agentId": "khoa", "role": "ENGINEER"}
        self.assertEqual(self.loop.askable({"id": "w", "projectId": "p1"}), [])

    def test_a_question_down_waits_like_one_up(self) -> None:
        self.loop.ask_agent({"id": "order", "projectId": "p1"}, "lease", self.content, "khoa", "How does escrow release work?")
        posted = self.posted()
        self.assertEqual((posted["kind"], posted["ownerAgentId"], posted["projectId"]), ("QUESTION", "khoa", "p1"))
        self.assertEqual(posted["blocks"], {"taskId": "order", "leaseToken": "lease"})


class FinalReportTest(unittest.TestCase):
    """The hand-in's report to a person (docs/agent-git-access-plan.md §3 step 5): where they asked for the work (its thread,
    or the console chat), else their preferred channel when the agent can reach them there, else (the tenant owner) the
    console; with its screenshots."""

    def setUp(self) -> None:
        AskingTest.setUp(self)
        self.loop.note_task = mock.Mock()
        self.loop.sync_secretary = mock.Mock()
        self.record = {"deliverables": [], "evidence": [{"criterion": 0, "evidence": "staging and production pass"}]}
        self.shots = ["/work/evidence/staging.png", "/work/evidence/prod.png"]
        self.thread = {"channel": "C1", "threadTs": "1.0", "connector": "sl"}
        #-- each screenshot is looked at before a person sees it (ScreenshotCheckTest): here they all pass
        self.loop.shots_fit_to_show = mock.Mock(side_effect=lambda images, content: (list(images), []))

    def prefer(self, email: str, channel: str) -> None:
        identity.link_person(self.memory, None, email)
        person = identity.person_of(self.memory, email)
        self.memory.upsert("person", person.title, person.summary, 0.9, "runtime", attrs={"preferred_channel": channel}, scope="company")

    def hand_in(self, task: dict) -> None:
        self.loop.hand_in(task, "lease", self.content, self.record, self.shots)

    def test_work_not_asked_in_a_chat_goes_to_the_owners_preferred_channel_with_the_screenshots(self) -> None:
        dm = {"chatId": "oc_dm", "rootId": "om_9", "connector": "lk"}
        self.loop.note_channel("owner", "lark", dm)
        self.loop.note_channel("owner", "slack", self.thread)
        self.prefer("thong@tamidi.com", "lark")
        self.hand_in({"id": "t1", "ref": "r1", "createdByUserId": "u1"})
        call = self.loop.agent.thread_say.call_args
        self.assertEqual(call.args[0], {"larkThread": dm})
        self.assertIn("Report the features worked on", call.args[1])
        self.assertEqual(call.kwargs["files"], self.shots)
        self.loop.tell_owner.assert_not_called()

    def test_else_the_thread_the_task_came_from(self) -> None:
        #-- the last channel they used isn't their preferred one: the report goes where the task came from
        self.loop.note_channel("owner", "lark", {"chatId": "oc_dm", "rootId": "om_9", "connector": "lk"})
        task = {"id": "t1", "ref": "r1", "createdByUserId": "u1", "slackThread": self.thread}
        self.hand_in(task)
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], task)
        self.assertEqual(self.loop.agent.thread_say.call_args.kwargs["files"], self.shots)

    def test_the_documents_it_made_go_to_the_chat_and_only_the_screenshots_to_the_console(self) -> None:
        task = {"id": "t1", "ref": "r1", "createdByUserId": "u1", "slackThread": self.thread}
        self.loop.hand_in(task, "lease", self.content, self.record, self.shots, ["/work/guide.md"])
        self.assertEqual(self.loop.agent.thread_say.call_args.kwargs["files"], [*self.shots, "/work/guide.md"])
        self.loop.agent.thread_say.return_value = False
        self.loop.hand_in({"id": "t2", "ref": "r2", "createdByUserId": "u1"}, "lease", self.content, self.record, self.shots, ["/work/guide.md"])
        self.assertEqual(self.loop.tell_owner.call_args.args[1], self.shots)

    def test_else_the_console_for_the_owner(self) -> None:
        self.loop.agent.thread_say.return_value = False
        self.hand_in({"id": "t1", "ref": "r1", "createdByUserId": "u1"})
        self.assertEqual(self.loop.tell_owner.call_args.args[1], self.shots)
        #-- asked in the console chat: answered there, even when they prefer Slack
        self.loop.agent.thread_say.reset_mock()
        self.loop.agent.thread_say.return_value = True
        self.loop.note_channel("owner", "slack", self.thread)
        self.prefer("thong@tamidi.com", "slack")
        self.hand_in({"id": "t2", "ref": "r2", "createdByUserId": "u1", "fromMessageId": "m1"})
        self.loop.agent.thread_say.assert_not_called()
        self.assertEqual(self.loop.tell_owner.call_count, 2)

    def test_a_person_outside_the_platform_where_they_asked_else_their_preferred_channel(self) -> None:
        dm = {"channel": "D7", "threadTs": "5.0", "connector": "sl"}
        self.loop.agent.sources = {"slack": mock.Mock(thread_of=lambda where: f"slack:{where['channel']}:{where['threadTs']}")}
        self.loop.note_channel("hanny@kmc.vn", "slack", dm)
        self.prefer("hanny@kmc.vn", "slack")
        giver = {"provider": "lark", "account": "ou_9", "email": "Hanny@kmc.vn"}
        lark = {"chatId": "oc_1", "rootId": "om_1", "connector": "lk"}
        task = {"id": "t1", "ref": "r1", "larkThread": lark, "giver": giver}
        self.hand_in(task)
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], task)
        self.assertIn("say whether it's good", self.loop.agent.thread_say.call_args.args[1])
        self.assertIn("lark:oc_1:om_1", self.loop.reviews()[0]["refs"])
        #-- the Lark thread can't be reached: their preferred channel
        self.loop.agent.thread_say.side_effect = lambda where, *a, **k: "slackThread" in where
        self.hand_in({**task, "id": "t2", "ref": "r2"})
        call = self.loop.agent.thread_say.call_args
        #-- as a new message in their chat, never in the thread they last wrote in
        self.assertEqual((call.args[0], call.kwargs["new"]), ({"slackThread": dm}, "task:t2"))
        #-- their verdict counts in either place: the Lark thread, and a reply on the report (the task's conversation)
        self.assertTrue({"lark:oc_1:om_1", "task:t2"} <= set(self.loop.reviews()[-1]["refs"]))
        self.assertNotIn("slack:D7:5.0", self.loop.reviews()[-1]["refs"])

    def test_an_agent_giver_reads_it_on_the_platform(self) -> None:
        self.hand_in({"id": "t1", "ref": "r1", "createdByAgentId": "sec"})
        self.loop.agent.thread_say.assert_not_called()
        self.loop.tell_owner.assert_not_called()
        self.assertEqual(self.loop.platform.call.call_args.args[2]["status"], "REVIEW")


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

    def test_an_order_whose_parts_were_all_cancelled_says_so(self) -> None:
        self.loop.handins = mock.Mock(return_value=[])
        self.loop.summary_of = lambda child: f"part {child['id']}"
        self.loop.report_up = mock.Mock()
        self.loop.complete_parent({"id": "order"}, "lease", self.content, [{"id": "a", "status": "CANCELLED"}, {"id": "b", "status": "FAILED"}])
        self.loop.platform.call.assert_any_call("PUT", "/agent-runtime/tasks/order", {"leaseToken": "lease", "status": "FAILED", "reason": "parts-failed"})
        said = self.loop.report_up.call_args.args[1]
        self.assertIn("part a (cancelled by the company owner)", said)
        self.assertIn("part b", said)

    def test_a_cancelled_part_is_closed(self) -> None:
        from agent_runtime.tasks import CLOSED

        self.assertIn("CANCELLED", CLOSED)


if __name__ == "__main__":
    unittest.main()


class TellPersonTest(unittest.TestCase):
    """A person is told by who they are: the runtime finds where they are reached, so the agent never needs a chat id (Mina
    once wrote the tenant owner's platform id to Slack: channel_not_found)."""

    def setUp(self) -> None:
        AskingTest.setUp(self)
        self.loop.agent.config = {**self.loop.agent.config, "projects": [{"id": "p1"}]}
        self.loop.send = mock.Mock()
        self.loop.team = lambda fresh=False: {"members": [{"id": "alex", "name": "Alex", "role": "ENGINEER"}], "keys": []}
        self.app = SimpleNamespace(ref="sl", projects=lambda mine: ["p1"])
        self.loop.agent.channels = SimpleNamespace(
            covers=lambda ref, project, mine: ref == "sl" and project in ("p1", "general"), of=lambda kind: [self.app] if kind == "slack" else [],
            slack_token=lambda ref: "xoxb-1")
        self.dm = {"channel": "D0CRC", "threadTs": "17.1", "connector": "sl"}

    def test_the_owner_on_slack_where_they_last_wrote_as_a_new_message(self) -> None:
        self.loop.note_channel("owner", "slack", self.dm)
        said = self.loop.tell_person("owner", "PR #22 was merged before review.", "slack", "task:t1", "p1")
        self.assertEqual(said, "Sent to the tenant owner on Slack.")
        call = self.loop.agent.thread_say.call_args
        self.assertEqual(call.args[0], {"slackThread": self.dm})
        self.assertEqual((call.kwargs["literal"], call.kwargs["new"]), (True, "task:t1"))
        #-- by an email of theirs, too
        self.assertEqual(self.loop.tell_person("Thong@tamidi.com", "again", "", "task:t1", "p1"), "Sent to the tenant owner on Slack.")

    def test_the_owner_in_the_console_when_no_chat_is_known(self) -> None:
        self.assertEqual(self.loop.tell_person("the tenant owner", "Done.", "", "task:t1", "p1"), "Sent to the tenant owner in the console chat.")
        self.assertEqual(self.loop.send.call_args.kwargs["to_owner"], True)
        self.loop.agent.thread_say.assert_not_called()

    def test_a_chat_they_never_wrote_on_is_said_plainly(self) -> None:
        self.loop.note_channel("owner", "lark", {"chatId": "oc_dm", "rootId": "om_9", "connector": "lk"})
        said = self.loop.tell_person("owner", "Done.", "slack", "task:t1", "p1")
        self.assertIn("can't reach them on Slack", said)
        self.assertIn("Lark", said)
        self.loop.agent.thread_say.assert_not_called()

    def test_a_slack_member_id_in_the_people_map_opens_their_direct_messages(self) -> None:
        node = identity.map_account(self.memory, "slack", "U07HIEU", "Hieu", "hieu@tamidi.com", "C1")
        self.assertTrue(node)
        with mock.patch("agent_runtime.slack.conversation", return_value="D0HIEU") as opened:
            said = self.loop.tell_person("Hieu", "Please build the pipeline for v0.1.0.", "slack", "task:t1", "p1")
        self.assertEqual(said, "Sent to Hieu on Slack.")
        self.assertEqual(opened.call_args.args, ("xoxb-1", "U07HIEU"))
        self.assertEqual(self.loop.agent.thread_say.call_args.args[0], {"slackThread": {"channel": "D0HIEU", "connector": "sl"}})

    def test_a_colleague_through_an_app_of_another_project_is_refused(self) -> None:
        self.loop.note_channel("hanny@kmc.vn", "slack", {"channel": "D7", "threadTs": "5.0", "connector": "other"})
        self.assertIn("isn't one of this work's project's apps", self.loop.tell_person("hanny@kmc.vn", "Hi", "", "task:t1", "p1"))
        self.loop.agent.thread_say.assert_not_called()

    def test_a_teammate_or_an_unknown_name_is_not_a_person_to_tell(self) -> None:
        self.assertIn("message_agent", self.loop.tell_person("Alex", "Review it", "", "task:t1", "p1"))
        self.assertIn("by their email", self.loop.tell_person("Dzung", "Hi", "", "task:t1", "p1"))
        self.assertIn("isn't a chat", self.loop.tell_person("owner", "Hi", "email", "task:t1", "p1"))

    def test_a_failed_send_is_said(self) -> None:
        self.loop.note_channel("owner", "slack", self.dm)
        self.loop.agent.thread_say.side_effect = ValueError("not sent to slack: channel_not_found")
        self.assertIn("channel_not_found", self.loop.tell_person("owner", "Hi", "slack", "task:t1", "p1"))

    def test_the_chat_they_prefer_is_kept_and_reached_first(self) -> None:
        self.loop.note_channel("owner", "slack", self.dm)
        self.loop.note_channel("owner", "console")
        self.assertEqual(self.loop.reach_of("owner"), ("console", {}))
        self.assertIn("from now on", self.loop.prefer_channel("owner", "Slack"))
        self.assertEqual(self.loop.reach_of("owner"), ("slack", self.dm))
        self.assertEqual(self.loop.reach_of("owner", last=False), ("slack", self.dm))
        #-- a chat they never wrote on: kept, and said
        self.assertIn("can't reach them on Lark yet", self.loop.prefer_channel("owner", "lark"))
        self.assertIn("Not kept", self.loop.prefer_channel("hanny@kmc.vn", "console"))


class JobTaskReportTest(unittest.TestCase):
    """A task a job's run took on reports where the job's results go (kept when it was taken on), as a new message: not
    the console, where the tenant owner wasn't looking."""

    def setUp(self) -> None:
        FinalReportTest.setUp(self)
        self.dm = {"channel": "D0CRC", "threadTs": "17.1", "connector": "sl"}
        self.memory.set_meta("report:t1", '{"channel": "slack", "place": {"channel": "D0CRC", "threadTs": "17.1", "connector": "sl"}, "conversation": "job:j1"}')

    def test_the_report_goes_to_the_jobs_chat(self) -> None:
        FinalReportTest.hand_in(self, {"id": "t1", "ref": "r1", "createdByUserId": "u1"})
        call = self.loop.agent.thread_say.call_args
        self.assertEqual(call.args[0], {"slackThread": self.dm})
        self.assertEqual(call.kwargs["new"], "job:j1")
        self.assertEqual(call.kwargs["files"], self.shots)
        self.loop.tell_owner.assert_not_called()

    def test_else_the_console(self) -> None:
        self.loop.agent.thread_say.return_value = False
        FinalReportTest.hand_in(self, {"id": "t1", "ref": "r1", "createdByUserId": "u1"})
        self.loop.tell_owner.assert_called_once()


class ScreenshotCheckTest(unittest.TestCase):
    """Screenshots a person is about to see are looked at first: a broken one (a desktop layout squeezed into a phone, the
    form cut off, labels on top of each other) is left out and the report says so, never sent as proof."""

    def setUp(self) -> None:
        AskingTest.setUp(self)
        self.loop.note_task = mock.Mock()
        self.loop.sync_secretary = mock.Mock()
        self.loop.provider = mock.Mock(return_value=SimpleNamespace(type="ANTHROPIC", models=["claude-sonnet-5-5"], key="k", base_url=None))
        self.loop.spend = mock.Mock()
        self.dir = tempfile.mkdtemp()
        self.good, self.broken = os.path.join(self.dir, "create.png"), os.path.join(self.dir, "squeezed.png")
        for path in (self.good, self.broken):
            with open(path, "wb") as handle:
                handle.write(b"\x89PNG\r\n\x1a\n...")

    def reply(self, text: str) -> SimpleNamespace:
        return SimpleNamespace(text=text, cost_usd=0.01)

    def test_a_broken_screenshot_is_left_out_and_the_report_says_why(self) -> None:
        self.loop.agent.thread_say.return_value = False
        answers = {"create.png": '{"fit": true}', "squeezed.png": '{"fit": false, "why": "the form is cut off at the right edge"}'}
        with mock.patch("agent_runtime.tasks.complete", side_effect=lambda *a, **k: self.reply(answers[a[5][0].name])) as looked:
            self.loop.hand_in({"id": "t1", "ref": "r1", "createdByUserId": "u1"}, "lease", self.content, {"deliverables": [], "evidence": []},
                              [self.good, self.broken])
        self.assertEqual(looked.call_count, 2)
        self.assertEqual(looked.call_args.args[5][0].media_type, "image/png")
        text, images = self.loop.tell_owner.call_args.args
        self.assertEqual(images, [self.good])
        self.assertIn("squeezed.png: the form is cut off at the right edge", text)
        self.assertIn("didn't send", text)

    def test_a_check_that_cant_run_keeps_the_screenshot(self) -> None:
        from agent_runtime.llm import ModelError

        with mock.patch("agent_runtime.tasks.complete", side_effect=ModelError("down")):
            kept, left_out = self.loop.shots_fit_to_show([self.good], self.content)
        self.assertEqual((kept, left_out), ([self.good], []))

    def test_an_agent_giver_reads_it_on_the_platform_unchecked(self) -> None:
        with mock.patch("agent_runtime.tasks.complete") as looked:
            self.loop.hand_in({"id": "t1", "ref": "r1", "createdByAgentId": "a2"}, "lease", self.content, {"deliverables": [], "evidence": []}, [self.good])
        looked.assert_not_called()
