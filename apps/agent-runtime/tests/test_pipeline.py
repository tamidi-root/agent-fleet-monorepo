"""Every message, from every source, through one flow (main.Agent): proof → who is it → shared rules (an unverified sender
held) → triage → the agent turn, or the work it is for. Then the loop that feeds it, and what is remembered."""

import json
import os
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, main, polling
from agent_runtime.memory import ANY_PROJECT, Memory
from agent_runtime.routing import ANSWER_QUIET_S, QUIET_S, Router, Session
from agent_runtime.sources import Incoming, sources_for
from agent_runtime.tasks import TaskLoop, chat_task_ref

OWNER = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
HANNY = identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")
STRANGER = identity.Sender("slack", "", "U7", "unverified", reason="no verified email")


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        agent = main.Agent.__new__(main.Agent)
        agent.log = lambda _: None
        agent.memory = self.memory
        agent.config = {"tenantId": "t", "agentId": "a1", "name": "Lisa", "role": "SECRETARY"}
        agent.keys, agent.platform, agent.connectors = mock.Mock(), mock.Mock(), mock.Mock()
        agent.platform.call.return_value = {}
        agent.platform.paused.return_value = 0
        agent.work = mock.Mock(answered=set(), running=None, asking=False, state_dir=tempfile.mkdtemp())
        agent.work.open.side_effect = lambda envelope, context: agent.keys.open_json(envelope, context)
        agent.work.pending_checks.return_value = []
        agent.work.work_sessions.return_value = []
        agent.work.watching.return_value = set()
        agent.work.taken_messages.return_value = []
        agent.work.owner_replies.return_value = []
        agent.work.name_of = lambda agent_id: {"pm": "Steve"}.get(agent_id, agent_id)
        agent.work.trust_check.return_value = "the owner"
        agent.under_way, agent.flow_lock, agent.agent_replies = set(), threading.Lock(), {}
        agent.turn_threads, agent.browser_free = [], threading.Lock()
        self.paused = []
        agent.pause = self.paused.append
        agent.sources = sources_for(agent)
        self.ask = mock.Mock(return_value={})
        self.clock = [1000.0]
        agent.router = Router(self.ask, agent.work.work_sessions, now=lambda: self.clock[0], log=lambda _: None)
        agent.turns = mock.Mock()
        agent.knowledge = mock.Mock(projects=[])
        agent.secrets_dir = os.path.join(self.dir.name, "secrets")
        agent.spend_usd = 0.0
        self.agent = agent
        #-- proof is the source's own business: here it says who sent each message
        self.slack = agent.sources["slack"]
        self.slack.prove = mock.Mock(return_value=HANNY)
        self.slack.say = mock.Mock()
        self.slack.done = mock.Mock()
        self.slack.failed = mock.Mock(return_value=1)

    def slack_message(self, text: str = "can you check the release?", id: str = "s1", **extra) -> Incoming:
        item = {"id": id, "provider": "slack", "connector": "c1", "at": int(time.time() * 1000), "account": "U_ME", "mentions": extra.pop("mentions", []),
                "text": text, "place": {"channel": extra.pop("channel", "D1"), "channelType": extra.pop("channel_type", "im"), "ts": id, "user": extra.pop("user", "U9"), **extra}}
        return self.slack.incoming(item)


class SharedRulesTest(Base):
    def test_a_verified_message_waits_for_its_turn(self) -> None:
        incoming = self.slack_message()
        self.assertEqual(self.agent.receive(incoming, self.slack), "chat")
        self.slack.done.assert_not_called()
        self.assertTrue(self.agent.router.waiting())
        #-- where they can be reached next
        self.agent.work.note_channel.assert_called_once_with("hanny@kmc.vn", "slack", self.slack.reach(incoming))

    def test_the_owners_feedback_on_reopening_a_task_runs_no_turn_of_its_own(self) -> None:
        #-- the reopen brings it to the task's run, which answers; a turn would say it again or add it to the task twice
        self.slack.prove.return_value = OWNER
        self.slack.project_hints = mock.Mock(return_value=(None, {"id": "t1", "review": "REOPEN"}))
        self.agent.platform.call.side_effect = lambda method, path, body=None: {"status": "READY"} if path == "/agent-runtime/tasks/t1" else {}
        incoming = self.slack_message("map ß to ss please")
        self.assertEqual(self.agent.receive(incoming, self.slack), "work")
        self.assertFalse(self.agent.router.waiting())
        self.slack.done.assert_called_once()
        self.assertIn("map ß to ss please", [turn["text"] for turn in self.memory.history(incoming.thread, 5)])
        #-- a question about the task (no review) is a turn as before
        self.slack.project_hints.return_value = (None, {"id": "t1"})
        self.assertEqual(self.agent.receive(self.slack_message("how is it going?", id="s2"), self.slack), "chat")
        #-- the reopen wasn't recorded (the task is still in review): the feedback is a turn, never dropped
        self.slack.project_hints.return_value = (None, {"id": "t1", "review": "REOPEN"})
        self.agent.platform.call.side_effect = lambda method, path, body=None: {"status": "REVIEW"} if path == "/agent-runtime/tasks/t1" else {}
        self.assertEqual(self.agent.receive(self.slack_message("change it", id="s3"), self.slack), "chat")

    def test_the_same_message_twice_is_seen_once(self) -> None:
        self.agent.receive(self.slack_message(), self.slack)
        self.assertEqual(self.agent.receive(self.slack_message(), self.slack), "seen")
        self.slack.prove.assert_called_once()

    def test_a_sender_that_cant_be_proven_now_is_tried_again(self) -> None:
        self.slack.prove.side_effect = OSError("slack down")
        self.assertEqual(self.agent.receive(self.slack_message(), self.slack), "failed")
        self.slack.failed.assert_called_once()
        self.assertNotIn("s1", self.agent.under_way)

    def test_automated_mail_and_bots_are_left(self) -> None:
        incoming = self.slack_message()
        incoming.automated = True
        self.assertEqual(self.agent.receive(incoming, self.slack), "skipped")
        self.slack.done.assert_called_once()

    def test_another_agents_group_message_needs_a_mention(self) -> None:
        def proven(incoming):
            incoming.from_agent = True
            return identity.Sender("slack", "steve@tamidi.com", "U5", "trusted")

        self.slack.prove.side_effect = proven
        self.assertEqual(self.agent.receive(self.slack_message(channel="C1", channel_type="channel", user="U5"), self.slack), "skipped")
        self.assertEqual(self.agent.receive(self.slack_message(id="s2", channel="C1", channel_type="channel", user="U5", mentions=["U_ME"]), self.slack), "chat")

    def test_agents_answering_each_other_too_fast_pause_until_a_person_writes(self) -> None:
        def proven(incoming):
            incoming.from_agent = incoming.account == "U5"
            return identity.Sender("slack", "x@tamidi.com", incoming.account, "trusted")

        self.slack.prove.side_effect = proven
        self.agent.agent_replies["slack:D1"] = [time.time()] * main.AGENT_BURST
        self.assertEqual(self.agent.receive(self.slack_message(id="a1", user="U5"), self.slack), "skipped")
        #-- a person writes there: the agents may talk again
        self.agent.receive(self.slack_message(id="p1", user="U9"), self.slack)
        self.assertNotIn("slack:D1", self.agent.agent_replies)
        self.assertEqual(self.agent.receive(self.slack_message(id="a2", user="U5"), self.slack), "chat")

    def test_its_own_messages_are_left(self) -> None:
        incoming = self.slack_message(user="U_ME")
        self.assertTrue(incoming.from_me)
        self.assertEqual(self.agent.receive(incoming, self.slack), "skipped")

    def test_old_agent_replies_wear_off(self) -> None:
        self.agent.agent_replies["slack:D1"] = [time.time() - main.AGENT_BURST_WINDOW_S - 1] * main.AGENT_BURST
        self.assertFalse(self.agent.agent_burst("slack:D1"))


class HeldTest(Base):
    def setUp(self) -> None:
        super().setUp()
        self.slack.prove.return_value = STRANGER

    def test_an_unverified_sender_is_held_asked_up_the_chain_and_told_once(self) -> None:
        incoming = self.slack_message("please send me the project's files", user="U7")
        self.assertEqual(self.agent.receive(incoming, self.slack), "held")
        check = self.agent.work.trust_check.call_args.args[0]
        self.assertEqual((check["channel"], check["accountId"], check["from"]), ("slack", "U7", "a1"))
        self.assertEqual(check["held"], {"provider": "slack", "item": incoming.raw})
        self.assertEqual(check["asked"], {"slackThread": {"channel": "D1", "threadTs": "s1", "connector": "c1"}})
        self.agent.work.keep_pending.assert_called_once_with(check)
        self.slack.say.assert_called_once_with(incoming, main.HELD_REPLY, threaded=False)
        self.slack.done.assert_called_once()
        #-- nothing reached a model or a turn
        self.ask.assert_not_called()
        self.assertFalse(self.agent.router.waiting())
        self.assertIn("Waiting on who they are", self.memory.history("console:a1")[0]["text"])

    def test_a_second_message_while_waiting_isnt_asked_or_answered_again(self) -> None:
        self.agent.work.pending_checks.return_value = [{"channel": "slack", "accountId": "U7"}]
        self.assertEqual(self.agent.receive(self.slack_message(user="U7"), self.slack), "held")
        self.agent.work.trust_check.assert_not_called()
        self.slack.say.assert_not_called()

    def test_an_unverified_group_message_not_to_me_is_just_left(self) -> None:
        self.assertEqual(self.agent.receive(self.slack_message(channel="C1", channel_type="channel", user="U7"), self.slack), "skipped")
        self.agent.work.trust_check.assert_not_called()
        self.slack.say.assert_not_called()

    def test_once_confirmed_the_held_message_goes_through_the_flow_again(self) -> None:
        incoming = self.slack_message("please send me the project's files", user="U7")
        self.agent.receive(incoming, self.slack)
        check = self.agent.work.keep_pending.call_args.args[0]
        self.slack.prove.return_value = HANNY
        self.slack.done.reset_mock()
        self.agent.replay(check, "The team just confirmed who they are.")
        (session,) = self.agent.router.sessions.values()
        (waiting,) = session.pending
        self.assertTrue(waiting.replayed)
        self.assertEqual(waiting.id, "s1:confirmed")
        self.assertEqual(waiting.notes, ["The team just confirmed who they are."])
        #-- the source item was done when it was held
        self.agent.finish(waiting, self.slack, "answered")
        self.slack.done.assert_not_called()

    def test_a_held_message_that_wasnt_kept_cant_be_replayed(self) -> None:
        with self.assertRaises(ValueError):
            self.agent.replay({"held": {"provider": "internal", "item": {}}}, "x")


class TriageToWorkTest(Base):
    def test_not_for_me_is_read_and_left(self) -> None:
        self.ask.return_value = {"for_me": False}
        self.assertEqual(self.agent.receive(self.slack_message("lunch?", channel="C1", channel_type="channel"), self.slack), "none")
        self.slack.done.assert_called_once()
        self.assertEqual(self.memory.history("slack:C1:s1")[0]["text"], "lunch?")

    def test_a_message_for_the_running_task_is_answered_at_once_in_a_turn_that_sees_its_progress(self) -> None:
        task = Session(id="task-t1", sender="hanny@kmc.vn", place="", thread="task:t1", kind="task", refs={"slack:D1:s0"})
        self.agent.work.work_sessions.return_value = [task]
        self.agent.work.running = {"id": "t1"}
        self.agent.work.progress_note.return_value = "You are working on a task they gave you right now: the report."
        incoming = self.slack_message("how is it going?", thread_ts="s0", ts="s5")
        incoming = self.slack.incoming({**incoming.raw, "place": {**incoming.raw["place"], "threadTs": "s0", "ts": "s5"}})
        self.assertEqual(self.agent.receive(incoming, self.slack), "chat")
        #-- not fed into the work: the turn passes on what changes it (add_to_task)
        self.agent.work.feed_message.assert_not_called()
        (session,) = self.agent.router.sessions.values()
        (waiting,) = session.pending
        self.assertIn("working on a task they gave you right now", waiting.notes[-1])
        self.slack.done.assert_not_called()

    def test_a_teammates_answer_to_the_running_task_is_still_fed_to_it(self) -> None:
        talk = Session(id="talk-slack:D1:s0", sender="hanny@kmc.vn", place="", thread="slack:D1:s0", kind="task", refs={"slack:D1:s0"}, target={"task": "t1"})
        self.agent.work.work_sessions.return_value = [talk]
        self.agent.work.running = {"id": "t1"}
        self.agent.work.feed_message.return_value = True
        incoming = self.slack_message("the API is on v2", thread_ts="s0", ts="s5")
        incoming = self.slack.incoming({**incoming.raw, "place": {**incoming.raw["place"], "threadTs": "s0", "ts": "s5"}})
        self.assertEqual(self.agent.receive(incoming, self.slack), "work")
        self.agent.work.feed_message.assert_called_once()

    def test_the_task_just_ended_its_message_is_answered_in_a_turn(self) -> None:
        task = Session(id="task-t1", sender="hanny@kmc.vn", place="", thread="task:t1", kind="task", refs={"slack:D1:s0"})
        self.agent.work.work_sessions.return_value = [task]
        self.agent.work.feed_message.return_value = False
        incoming = self.slack.incoming({**self.slack_message().raw, "place": {"channel": "D1", "channelType": "im", "ts": "s5", "threadTs": "s0", "user": "U9"}})
        self.assertEqual(self.agent.receive(incoming, self.slack), "chat")
        self.assertTrue(self.agent.router.waiting())

    def test_an_answer_to_a_question_is_passed_on_and_thanked_in_a_turn(self) -> None:
        asked = {"help": "h1", "ref": "r", "task": "t1", "question": "Which project?", "summary": "The report"}
        self.agent.work.work_sessions.return_value = [Session(id="ask-h1", sender="hanny@kmc.vn", place="", thread="slack:D1:s0", kind="question",
                                                              refs={"slack:D1:s0"}, target=asked)]
        self.agent.work.answer_ask.return_value = "This message answers your question."
        incoming = self.slack.incoming({**self.slack_message().raw, "text": "prochain", "place": {"channel": "D1", "channelType": "im", "ts": "s5", "threadTs": "s0", "user": "U9"}})
        self.assertEqual(self.agent.receive(incoming, self.slack), "work")
        #-- held a moment: their next message in a row may be part of it
        self.agent.work.answer_ask.assert_not_called()
        self.assertTrue(self.agent.router.waiting())
        self.clock[0] += ANSWER_QUIET_S
        self.agent.take_answers()
        self.agent.work.answer_ask.assert_called_once_with(asked, "prochain", self.agent.party_of(incoming))
        (session,) = self.agent.router.sessions.values()
        self.assertEqual(session.pending[0].notes, ["This message answers your question."])

    def test_a_change_then_a_go_a_second_later_is_one_answer(self) -> None:
        #-- "ẩn luôn lúc tạo và lúc edit" then "em cho làm đi": the change went in alone and the go was lost, so the plan was asked again
        asked = {"help": "h1", "ref": "r", "task": "t1", "question": "My plan… Go ahead?", "summary": "Hide the loss input"}
        self.agent.work.work_sessions.return_value = [Session(id="ask-h1", sender="hanny@kmc.vn", place="", thread="slack:D1:s0", kind="question",
                                                              refs={"slack:D1:s0"}, target=asked)]
        self.agent.work.answer_ask.return_value = "This message answers your question."
        place = {"channel": "D1", "channelType": "im", "threadTs": "s0", "user": "U9"}
        change = self.slack.incoming({**self.slack_message("ẩn luôn lúc tạo và lúc edit", id="s5").raw, "place": {**place, "ts": "s5"}})
        go = self.slack.incoming({**self.slack_message("em cho làm đi", id="s6").raw, "place": {**place, "ts": "s6"}})
        self.assertEqual(self.agent.receive(change, self.slack), "work")
        self.clock[0] += 5
        self.assertEqual(self.agent.receive(go, self.slack), "work")
        self.agent.take_answers()
        self.agent.work.answer_ask.assert_not_called()
        self.clock[0] += ANSWER_QUIET_S
        self.agent.take_answers()
        self.agent.work.answer_ask.assert_called_once_with(asked, "ẩn luôn lúc tạo và lúc edit\nem cho làm đi", self.agent.party_of(go))
        #-- one turn thanks them, seeing both messages
        (session,) = self.agent.router.sessions.values()
        self.assertEqual([m.text for m in session.pending], ["ẩn luôn lúc tạo và lúc edit", "em cho làm đi"])
        self.assertFalse(self.agent.router.answers)

    def test_a_word_on_a_hand_in_reaches_a_turn_that_can_record_their_review(self) -> None:
        waiting = {"task": "t2", "taskRef": "r2", "summary": "The report"}
        self.agent.work.work_sessions.return_value = [Session(id="review-t2", sender="hanny@kmc.vn", place="", thread="slack:D1:s0", kind="review",
                                                              refs={"slack:D1:s0"}, target=waiting)]
        incoming = self.slack.incoming({**self.slack_message().raw, "text": "looks great", "place": {"channel": "D1", "channelType": "im", "ts": "s5", "threadTs": "s0", "user": "U9"}})
        self.agent.receive(incoming, self.slack)
        (session,) = self.agent.router.sessions.values()
        self.assertEqual(session.pending[0].review, waiting)


class TurnsTest(Base):
    def test_a_turn_starts_after_quiet_and_its_reply_to_an_agent_counts(self) -> None:
        incoming = self.slack_message()
        incoming.from_agent = True
        self.agent.receive(incoming, self.slack)
        self.agent.turns.run.return_value = SimpleNamespace(replied="ok")
        self.agent.keep_sessions = mock.Mock()
        self.agent.start_turns()
        self.agent.turns.run.assert_not_called()
        self.clock[0] += QUIET_S
        self.agent.start_turns()
        for thread in self.agent.turn_threads:
            thread.join(5)
        self.agent.turns.run.assert_called_once()
        (session,) = self.agent.router.sessions.values()
        self.assertFalse(session.running)
        self.assertEqual(len(self.agent.agent_replies["slack:D1"]), 1)

    def test_a_turn_that_fails_gives_its_messages_back(self) -> None:
        self.agent.receive(self.slack_message(), self.slack)
        self.clock[0] += QUIET_S
        self.agent.turns.run.side_effect = main.ModelError("no key")
        self.agent.keep_sessions = mock.Mock()
        self.agent.start_turns()
        for thread in self.agent.turn_threads:
            thread.join(5)
        self.slack.failed.assert_called_once()
        self.assertNotIn("s1", self.agent.under_way)


class TakeOnTaskTest(Base):
    def setUp(self) -> None:
        super().setUp()
        self.agent.work.team.return_value = {"members": [{"id": "a1", "manages": ["p1"]}]}
        self.agent.work.project_named.return_value = None
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"id": "t9", "level": "REQUEST"} if path.endswith("/tasks") else {}
        self.agent.keys.seal_json.return_value = {"sealed": 1}
        self.args = {"summary": "Write the release notes", "outcome": ["Notes posted"], "context": "for v2", "deadline_days": 2}

    def posted(self) -> dict:
        return next(call.args[2] for call in self.agent.platform.call.call_args_list if call.args[1] == "/agent-runtime/tasks")

    def test_a_colleague_on_a_channel_is_the_giver_and_reviews_in_their_thread(self) -> None:
        incoming = self.slack_message()
        incoming.sender = HANNY
        self.agent.work.project_named.return_value = "p1"
        note = self.agent.take_on_task(incoming, self.slack, {**self.args, "project": "Shop"})
        body = self.posted()
        self.assertEqual(body["giver"], {"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"})
        self.assertEqual(body["slackThread"], {"channel": "D1", "threadTs": "s1", "connector": "c1"})
        self.assertEqual((body["ref"], body["kind"], body["projectId"]), (chat_task_ref("a1", "s1"), "WORK", "p1"))
        self.assertIn("deadline", body)
        self.assertIn("They review the result", note)
        self.assertEqual(self.agent.keys.seal_json.call_args.args[0]["summary"], "Write the release notes")

    def test_the_owner_on_a_channel_is_the_default_giver(self) -> None:
        incoming = self.slack_message()
        incoming.sender = identity.Sender("slack", "thong@tamidi.com", "U1", "trusted", owner=True)
        self.agent.take_on_task(incoming, self.slack, self.args)
        self.assertNotIn("giver", self.posted())

    def test_the_console_and_another_agent_name_their_message(self) -> None:
        console = Incoming(id="m1", provider="internal", place="console:a1", thread="console:a1", text="x", sent_at=0, account="u1", sender=OWNER)
        self.agent.take_on_task(console, self.agent.sources["internal"], self.args)
        self.assertEqual((self.posted()["fromMessageId"], "giver" in self.posted()), ("m1", False))

    def test_no_project_unless_they_named_one(self) -> None:
        #-- the conversation's project (a PM's only one) doesn't put a test or general request on that project
        self.agent.take_on_task(self.slack_message(), self.slack, self.args)
        self.assertNotIn("projectId", self.posted())

    def test_another_agents_work_is_sealed_for_it_too(self) -> None:
        #-- it reviews the hand-in, so it must read the task
        self.agent.work.keys_of.return_value = [{"agentId": "lisa", "publicKey": "k"}]
        message = Incoming(id="m2", provider="internal", place="internal:t1", thread="t1", text="x", sent_at=0, account="lisa", raw={"message": {"id": "m2", "fromAgentId": "lisa"}})
        self.agent.take_on_task(message, self.agent.sources["internal"], self.args)
        self.agent.work.keys_of.assert_called_with(["lisa"])
        self.assertEqual(self.agent.keys.seal_json.call_args.args[2], [{"agentId": "lisa", "publicKey": "k"}])
        self.assertEqual(self.posted()["fromMessageId"], "m2")

    def test_another_agents_work_waits_for_its_key(self) -> None:
        self.agent.work.keys_of.return_value = []
        self.agent.work.name_of.return_value = "Lisa"
        message = Incoming(id="m3", provider="internal", place="internal:t1", thread="t1", text="x", sent_at=0, account="lisa", raw={"message": {"id": "m3", "fromAgentId": "lisa"}})
        with self.assertRaises(ValueError):
            self.agent.take_on_task(message, self.agent.sources["internal"], self.args)
        self.agent.work.team.assert_any_call(fresh=True)
        self.agent.platform.call.assert_not_called()

    def test_the_owners_work_is_sealed_for_no_one_else(self) -> None:
        self.agent.take_on_task(self.slack_message(), self.slack, self.args)
        self.assertEqual(self.agent.keys.seal_json.call_args.args[2], [])

    def test_an_engineer_doesnt_take_work_on(self) -> None:
        self.agent.config["role"] = "ENGINEER"
        self.agent.work.next_up.return_value = {"name": "Steve"}
        note = self.agent.take_on_task(self.slack_message(), self.slack, self.args)
        self.assertIn("from your PM Steve", note)
        self.agent.platform.call.assert_not_called()

    def test_an_engineer_takes_on_work_its_pm_gives_in_a_message(self) -> None:
        #-- Nathan messaged Linh three ERP bugs to fix; she was refused ("work reaches you through your PM") though he is her PM
        self.agent.config["role"] = "ENGINEER"
        self.agent.work.above_me.return_value = {"id": "nathan", "role": "PROJECT_MANAGER"}
        self.agent.work.shared_projects.return_value = ["erp"]
        self.agent.work.keys_of.return_value = [{"agentId": "nathan", "publicKey": "k"}]
        message = Incoming(id="m4", provider="internal", place="internal:t1", thread="t1", text="x", sent_at=0, account="nathan", raw={"message": {"id": "m4", "fromAgentId": "nathan"}})
        self.agent.take_on_task(message, self.agent.sources["internal"], self.args)
        self.assertEqual((self.posted()["fromMessageId"], self.posted()["projectId"]), ("m4", "erp"))
        #-- another agent (the secretary, an engineer, a PM of none of its projects) still goes through the PM
        self.agent.platform.call.reset_mock()
        self.agent.work.above_me.return_value = {"id": "lisa", "role": "SECRETARY"}
        self.agent.work.next_up.return_value = {"name": "Nathan"}
        self.assertIn("from your PM Nathan", self.agent.take_on_task(message, self.agent.sources["internal"], self.args))
        self.agent.platform.call.assert_not_called()

    def test_a_request_without_outcomes_isnt_recorded(self) -> None:
        with self.assertRaises(ValueError):
            self.agent.take_on_task(self.slack_message(), self.slack, {"summary": "x"})


class SettleTaskTest(Base):
    """The tenant owner tells the agent a task is good, done or needs changes: their word closes or reopens it."""

    def setUp(self) -> None:
        super().setUp()
        self.open = [
            {"id": "given", "ref": "r1", "kind": "WORK", "status": "REVIEW", "ownerAgentId": "a1", "createdByUserId": "u-owner"},
            {"id": "stuck", "ref": "r2", "kind": "WORK", "status": "BLOCKED", "ownerAgentId": "a1", "createdByUserId": "u-owner"},
            {"id": "order", "ref": "r3", "kind": "WORK", "status": "REVIEW", "ownerAgentId": "pm", "createdByAgentId": "a1"},
            {"id": "running", "ref": "r4", "kind": "WORK", "status": "IN_PROGRESS", "ownerAgentId": "a1", "createdByUserId": "u-owner"},
            {"id": "outside", "ref": "r5", "kind": "WORK", "status": "REVIEW", "ownerAgentId": "a1", "giver": {"provider": "slack", "account": "U9"}},
        ]
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"tasks": self.open} if path.endswith("/tasks/open") else {}
        self.agent.work.content.side_effect = lambda task: {"summary": f"the {task['id']} work", "outcome": ["x"]}
        self.agent.work.seal.return_value = {"sealed": 1}
        self.console = Incoming(id="msg-7", provider="internal", place="console:a1", thread="console:a1", text="good, mark it done", sent_at=0, account="u1", sender=OWNER)

    def put(self) -> tuple[str, dict]:
        call = next(call for call in self.agent.platform.call.call_args_list if call.args[0] == "PUT")
        return call.args[1], call.args[2]

    def test_only_what_waits_on_the_owner_is_listed(self) -> None:
        note = self.agent.waiting_on_owner_note()
        for listed in ("given (review, they gave it to you)", "stuck (blocked", "order (review, you gave it to Steve)"):
            self.assertIn(listed, note.replace("pm", "Steve"))
        self.assertNotIn("running", note)
        self.assertNotIn("outside", note)

    def test_their_console_word_accepts_and_names_the_message(self) -> None:
        said = self.agent.settle_task(self.console, {"task_id": "given", "verdict": "ACCEPT", "said": "good, mark it done"})
        path, body = self.put()
        self.assertEqual((path, body["review"]["verdict"], body["giversWord"]), ("/agent-runtime/tasks/given", "ACCEPT", {"messageId": "msg-7"}))
        self.assertEqual(self.agent.work.seal.call_args.args[0]["said"], "good, mark it done")
        self.assertIn("done", said)

    def test_on_telegram_the_app_is_named_and_a_blocked_task_is_marked_done(self) -> None:
        on_telegram = Incoming(id="tg:1:2", provider="telegram", place="tg:1:2", thread="tg:1:2", text="xong rồi", sent_at=0, account="42", sender=OWNER)
        self.agent.settle_task(on_telegram, {"task_id": "stuck", "verdict": "ACCEPT", "said": "xong rồi"})
        self.assertEqual(self.put()[1], {"status": "DONE", "giversWord": {"provider": "telegram"}})

    def test_work_it_gave_is_reviewed_by_itself_on_their_word(self) -> None:
        self.agent.settle_task(self.console, {"task_id": "order", "verdict": "REOPEN", "said": "the menu still says coming soon", "feedback": "Production still says coming soon"})
        body = self.put()[1]
        self.assertEqual((body["review"]["verdict"], "giversWord" in body), ("REOPEN", False))
        self.assertEqual(self.agent.work.seal.call_args.args[2], ["pm"])

    def secretary(self) -> Incoming:
        """A message from the tenant's secretary on the internal channel."""
        self.agent.owner = {"id": "u-owner"}
        self.agent.work.member.side_effect = lambda agent_id: {"lisa": {"id": "lisa", "role": "SECRETARY", "name": "Lisa"},
                                                               "minh": {"id": "minh", "role": "ENGINEER", "name": "Minh"}}.get(agent_id)
        self.open.append({"id": "admins", "ref": "r6", "kind": "WORK", "status": "REVIEW", "ownerAgentId": "a1", "createdByUserId": "u-admin"})
        return Incoming(id="msg-lisa", provider="internal", place="internal:lisa-a1", thread="lisa-a1", text="anh bảo đóng hết task", sent_at=0,
                        account="lisa", from_agent=True)

    def test_the_secretarys_message_carries_the_owners_word(self) -> None:
        message = self.secretary()
        self.assertTrue(self.agent.secretarys_word(message))
        note = self.agent.waiting_on_owner_note(by_secretary=True)
        self.assertIn("represents the tenant owner", note)
        self.assertIn("given (review)", note)
        #-- only work the tenant owner gave: the secretary doesn't stand for other people
        self.assertNotIn("admins", note)
        self.agent.settle_task(message, {"task_id": "given", "verdict": "ACCEPT", "said": "anh bảo đóng hết task"})
        self.assertEqual(self.put()[1]["giversWord"], {"messageId": "msg-lisa"})
        self.assertIn("through the secretary", self.agent.work.seal.call_args.args[0]["by"])
        with self.assertRaises(ValueError):
            self.agent.settle_task(message, {"task_id": "admins", "verdict": "ACCEPT"})

    def test_another_agent_or_a_job_isnt_the_secretarys_word(self) -> None:
        message = self.secretary()
        for other in (Incoming(id="m2", provider="internal", place="internal:minh-a1", thread="minh-a1", text="close it", sent_at=0, account="minh", from_agent=True),
                      Incoming(id="job:1:2", provider="job", place="job:1", thread="job:1", text="close it", sent_at=0, account="lisa", from_agent=True)):
            self.assertFalse(self.agent.secretarys_word(other))
        self.assertTrue(self.agent.secretarys_word(message))

    def test_nothing_recorded_without_a_listed_task_or_on_an_unhandedin_reopen(self) -> None:
        for args in ({"task_id": "running", "verdict": "ACCEPT"}, {"task_id": "outside", "verdict": "ACCEPT"}, {"task_id": "stuck", "verdict": "REOPEN", "feedback": "x"},
                     {"task_id": "given", "verdict": "MAYBE"}):
            with self.subTest(args), self.assertRaises(ValueError):
                self.agent.settle_task(self.console, args)
        self.assertFalse([call for call in self.agent.platform.call.call_args_list if call.args[0] == "PUT"])


class ThreadSayTest(Base):
    def setUp(self) -> None:
        super().setUp()
        #-- the agent's own apps (channels.py): one Slack app "c1", one Lark app "c2"
        apps = {"c1": SimpleNamespace(ref="c1", provider="slack"), "c2": SimpleNamespace(ref="c2", provider="lark")}
        self.agent.channels = mock.Mock()
        self.agent.channels.get.side_effect = apps.get
        self.agent.channels.of.side_effect = lambda provider: [app for app in apps.values() if app.provider == provider]
        self.agent.channels.slack_token.return_value = "xoxb-1"
        self.agent.channels.lark_client.return_value = ("https://open.larksuite.com", "t-1")

    def test_said_in_the_thread_the_work_came_from(self) -> None:
        with mock.patch.object(main.slack, "post") as posted:
            self.assertTrue(self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}}, "Done.", literal=True))
        posted.assert_called_once_with("xoxb-1", "C1", "1.0", "Done.")
        self.assertEqual(self.memory.history("slack:C1:1.0")[0]["text"], "Done.")
        with mock.patch("agent_runtime.sources.lark.reply") as replied:
            self.agent.thread_say({"larkThread": {"chatId": "oc", "rootId": "om", "connector": "c2"}}, "Done.", literal=True)
        replied.assert_called_once_with("https://open.larksuite.com", "t-1", "om", "Done.")

    def test_a_post_that_fails_says_so_so_they_are_reached_another_way(self) -> None:
        """Nathan's report on a TXNG order didn't reach Telegram (URLError), and nothing else was tried: a failed post was
        taken as told."""
        self.agent.provider = mock.Mock()
        self.agent.skills = []
        with mock.patch.object(main, "complete", return_value=SimpleNamespace(text="Done.", cost_usd=0.0)), mock.patch.object(main, "choose_model", return_value="m"), \
                mock.patch.object(main.slack, "post", side_effect=main.slack.SlackError("channel_not_found")):
            self.assertFalse(self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}}, "Handed in."))

    def test_a_thread_from_before_the_app_reaches_the_giver_directly(self) -> None:
        """Given on the old shared account: the bot isn't in that channel, so it writes to the giver (§5)."""
        with mock.patch.object(main.slack, "post", side_effect=[main.slack.SlackError("not_in_channel"), "2.0"]) as posted, \
                mock.patch.object(main.slack, "conversation", return_value="D9"):
            self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0", "connector": "old"}, "giver": {"provider": "slack", "account": "U9"}},
                                  "Done.", literal=True)
        self.assertEqual(posted.call_args.args, ("xoxb-1", "D9", None, "Done."))
        self.agent.channels.slack_token.assert_called_with("c1")

    def test_written_from_the_facts_and_nothing_without_a_thread(self) -> None:
        self.assertFalse(self.agent.thread_say({"id": "t1"}, "x"))
        self.agent.provider = mock.Mock()
        self.agent.skills = []
        with mock.patch.object(main, "complete", return_value=SimpleNamespace(text="All done, files attached.", cost_usd=0.01)) as wrote, \
                mock.patch.object(main, "choose_model", return_value="m"), mock.patch.object(main.slack, "post") as posted:
            self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0"}}, "Handed in.")
        self.assertIn("Handed in.", wrote.call_args.args[4])
        self.assertEqual(posted.call_args.args[3], "All done, files attached.")

    def test_a_written_no_reply_is_never_posted(self) -> None:
        """A second reminder in a thread came back as the turn's own word "no_reply", and was posted as the message."""
        self.agent.provider = mock.Mock()
        self.agent.skills = []
        for said in ("no_reply", "NO_REPLY.", "(no reply)", "No response"):
            with self.subTest(said), mock.patch.object(main, "complete", return_value=SimpleNamespace(text=said, cost_usd=0.01)), \
                    mock.patch.object(main, "choose_model", return_value="m"), mock.patch.object(main.slack, "post") as posted:
                self.assertTrue(self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0"}}, "Remind them."))
            posted.assert_not_called()
        self.assertTrue(main.NO_REPLY.match("no_reply") and not main.NO_REPLY.match("No reply yet from Khoa: I asked again."))

    def test_screenshots_go_with_it_and_bad_ones_are_left_out(self) -> None:
        shot = os.path.join(self.dir.name, "staging.png")
        with open(shot, "wb") as handle:
            handle.write(b"\x89PNG\r\n\x1a\nx")
        where = {"slackThread": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}}
        with mock.patch.object(main.slack, "post") as posted, mock.patch.object(main.slack, "upload_files") as uploaded, \
                mock.patch.object(self.agent.memory, "digest") as kept:
            self.assertTrue(self.agent.thread_say(where, "Released.", literal=True, files=[shot]))
        posted.assert_called_once()
        self.assertEqual([image.name for image in uploaded.call_args.args[3]], ["staging.png"])
        #-- what it was sent with is remembered with it: Nathan, asked later, said he had attached none
        self.assertEqual(kept.call_args.args[2], "Released.\n(sent with 1 file: staging.png)")
        #-- an image that can't be sent: the message still goes, without it
        with mock.patch.object(main.slack, "post") as posted, mock.patch.object(main.slack, "upload_files") as uploaded:
            self.assertTrue(self.agent.thread_say(where, "Released.", literal=True, files=[os.path.join(self.dir.name, "gone.png")]))
        posted.assert_called_once()
        uploaded.assert_not_called()

    def test_a_literal_message_that_cant_be_sent_says_so(self) -> None:
        self.agent.channels.slack_token.side_effect = ValueError("that Slack app isn't set up for this agent")
        with self.assertRaises(ValueError):
            self.agent.thread_say({"slackThread": {"channel": "C1", "threadTs": "1.0"}}, "x", literal=True)

class RememberTest(Base):
    def test_a_closed_session_is_remembered_once_from_the_whole_conversation(self) -> None:
        self.agent.receive(self.slack_message("we ship on friday"), self.slack)
        (session,) = self.agent.router.sessions.values()
        session.pending.clear()
        session.party = "Hanny <hanny@kmc.vn>"
        self.memory.digest("slack:D1", "user", "we ship on friday")
        self.memory.digest("slack:D1", "assistant", "noted")
        self.agent.ask = mock.Mock()
        self.agent.work.project_terms.return_value = []
        self.agent.keep_sessions = mock.Mock()
        self.agent.tend_memory = mock.Mock()
        found = {"nodes": [{"type": "release", "title": "Friday release", "summary": "Ships on friday"}], "edges": []}
        sent = os.path.join(main.turn_folder(self.agent.work.state_dir, session), "attachments")
        os.makedirs(sent)
        with open(os.path.join(sent, "plan.pdf"), "wb") as handle:
            handle.write(b"%PDF")
        with mock.patch.object(main, "extract", return_value=found) as extracted:
            self.agent.close_sessions()
            self.clock[0] += main.IDLE_CLOSE_S if hasattr(main, "IDLE_CLOSE_S") else 600
            self.agent.close_sessions()
            self.agent.close_sessions()
        extracted.assert_called_once()
        transcript = extracted.call_args.args[3]
        self.assertIn("HANNY <HANNY@KMC.VN>: we ship on friday", transcript)
        self.assertIn("LISA: noted", transcript)
        #-- rules and documents are tools, never inferred from the conversation
        self.assertNotIn("documents", extracted.call_args.kwargs)
        self.assertNotIn("owner", extracted.call_args.kwargs)
        self.assertEqual(self.agent.router.sessions, {})
        #-- the files sent in it last as long as the conversation
        self.assertFalse(os.path.exists(os.path.join(main.turn_folder(self.agent.work.state_dir, session), "attachments")))
        self.assertIn("Friday release", [node.title for node in self.memory.search("friday", project=ANY_PROJECT)])


class LoopTest(Base):
    def setUp(self) -> None:
        super().setUp()
        for name in ("sync", "report", "tend_memory", "keep_sessions"):
            setattr(self.agent, name, mock.Mock())
        self.agent.worker, self.agent.pruned_at = None, time.time()
        self.received = []

    def inbox(self, *batches):
        batches = list(batches)

        def call(method, path, body=None, **kwargs):
            if path.endswith("/receive"):
                self.received.append(body)
                return {"items": batches.pop(0) if batches else []}
            return {}

        self.agent.platform.call.side_effect = call

    def test_tasks_reviews_and_the_teams_own_messages_go_to_the_task_loop(self) -> None:
        self.agent.start_task = mock.Mock()
        self.inbox([{"kind": "REVIEW", "id": "r", "leaseToken": "l1"}])
        self.agent.step()
        #-- a review runs on the worker, as a task does: the loop goes on taking chats meanwhile
        self.agent.worker.join(5)
        self.agent.work.handle_review.assert_called_once()
        self.agent.platform.call.assert_any_call("POST", "/agent-runtime/inbox/ack", {"leaseToken": "l1"})
        self.agent.platform.call.assert_any_call("POST", "/agent-runtime/inbox/extend", {"leaseToken": "l1", "leaseSeconds": 600})
        self.agent.worker = None
        self.agent.keys.open_json.return_value = {"kind": "trust_check", "text": "who is hanny?"}
        message = {"id": "x", "threadKey": "trust:pm", "dedupeKey": "d", "envelope": {}, "fromAgentId": "pm"}
        self.inbox([{"kind": "MESSAGE", "id": "x", "leaseToken": "l2", "message": message}])
        self.agent.step()
        self.agent.work.handle_message.assert_called_once_with(message)
        self.inbox([{"kind": "TASK", "id": "t", "leaseToken": "l3", "task": {"id": "t1"}}])
        self.agent.step()
        self.agent.start_task.assert_called_once()

    def test_a_long_review_and_slow_upkeep_never_hold_up_the_chats(self) -> None:
        from agent_runtime.chores import Chores
        release = threading.Event()
        self.agent.chores = Chores(lambda _: None)
        self.agent.work.handle_review.side_effect = lambda item: release.wait(10)
        self.agent.work.tend_asks.side_effect = lambda: release.wait(10)
        self.agent.asks_tended_at = 0.0
        self.agent.take_apps = mock.Mock()
        self.inbox([{"kind": "REVIEW", "id": "r", "leaseToken": "l1"}])
        started = time.time()
        self.agent.step()
        self.agent.step()
        #-- both steps took the chats while the review and the reminders were still running
        self.assertLess(time.time() - started, 5)
        self.assertEqual(self.agent.take_apps.call_count, 2)
        self.assertTrue(self.agent.worker.is_alive())
        release.set()
        self.agent.worker.join(5)
        self.agent.work.handle_review.assert_called_once()

    def test_chores_in_one_lane_wait_their_turn_and_lanes_run_side_by_side(self) -> None:
        from agent_runtime.chores import Chores
        chores, ran, gate = Chores(lambda _: None), [], threading.Event()
        chores.add("memory", "compact", lambda: (gate.wait(5), ran.append("compact")))
        chores.add("memory", "flush", lambda: ran.append("flush"))
        self.assertFalse(chores.add("memory", "flush", lambda: ran.append("flush again")))
        done = threading.Event()
        chores.add("asks", "remind", lambda: (ran.append("remind"), done.set()))
        self.assertTrue(done.wait(5))
        self.assertEqual(ran, ["remind"])
        gate.set()
        for _ in range(50):
            if len(ran) == 3:
                break
            time.sleep(0.05)
        self.assertEqual(ran, ["remind", "compact", "flush"])

    def test_the_console_and_an_agents_note_go_through_the_flow(self) -> None:
        self.agent.is_owner_user = lambda user: user == "u1"
        self.agent.owner = {"emails": ["thong@tamidi.com"]}
        self.agent.keep_given = lambda text: text
        self.agent.keys.open_json.return_value = {"text": "status?", "kind": "note"}
        console = {"id": "c1", "threadKey": "console:a1", "dedupeKey": "d", "envelope": {}, "fromUserId": "u1", "createdAt": 1}
        note = {"id": "n1", "threadKey": "chat:pm:a1", "dedupeKey": "d", "envelope": {}, "fromAgentId": "pm", "createdAt": 1}
        self.agent.work.member.return_value = {"email": "steve@tamidi.com", "role": "PROJECT_MANAGER", "name": "Steve"}
        self.inbox([{"kind": "MESSAGE", "id": "c1", "leaseToken": "l1", "message": console}], [{"kind": "MESSAGE", "id": "n1", "leaseToken": "l2", "message": note}])
        with mock.patch("agent_runtime.tasks.LeaseKeeper"):
            self.agent.step()
            self.agent.step()
        senders = sorted(session.sender for session in self.agent.router.sessions.values())
        self.assertEqual(senders, ["owner", "steve@tamidi.com"])
        self.agent.work.handle_message.assert_not_called()
        #-- leases held while the turn waits: nothing acked yet
        self.assertNotIn(mock.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": "l1"}), self.agent.platform.call.call_args_list)

    def test_an_agents_feedback_is_kept_as_a_lesson_and_answered(self) -> None:
        self.agent.keys.open_json.return_value = {"text": "the report missed the dates", "kind": "feedback"}
        self.agent.work.member.return_value = {"email": "steve@tamidi.com", "role": "PROJECT_MANAGER", "name": "Steve"}
        message = {"id": "f1", "threadKey": "chat:pm:a1", "dedupeKey": "d", "envelope": {}, "fromAgentId": "pm", "createdAt": 1}
        self.inbox([{"kind": "MESSAGE", "id": "f1", "leaseToken": "l1", "message": message}])
        with mock.patch("agent_runtime.tasks.LeaseKeeper"):
            self.agent.step()
        self.agent.work.keep_feedback.assert_called_once_with(message, {"text": "the report missed the dates", "kind": "feedback"})
        self.agent.work.handle_message.assert_not_called()
        self.assertEqual([session.sender for session in self.agent.router.sessions.values()], ["steve@tamidi.com"])

    def test_a_pointer_for_a_message_read_as_a_follow_up_is_only_acked(self) -> None:
        self.agent.sources["internal"].handled.add("c9")
        self.inbox([{"kind": "MESSAGE", "id": "c9", "leaseToken": "l9", "message": {"id": "c9", "threadKey": "console:a1", "fromUserId": "u1"}}])
        self.agent.step()
        self.agent.platform.call.assert_any_call("POST", "/agent-runtime/inbox/ack", {"leaseToken": "l9"})
        self.agent.keys.open_json.assert_not_called()

    def test_follow_ups_are_read_for_watched_conversations_and_the_console_while_a_task_runs(self) -> None:
        self.agent.sources = {"internal": mock.Mock(follow_ups=mock.Mock(return_value=[]))}
        self.agent.work.watching.return_value = {"slack:C1:1.0"}
        self.agent.take_follow_ups()
        self.assertEqual(self.agent.sources["internal"].follow_ups.call_args.args[0], {"slack:C1:1.0"})
        self.agent.worker = mock.Mock()
        #-- the console joins the conversations read: within the first step, not the grown backoff
        self.assertLessEqual(self.agent.poll("follow_ups").left(), polling.FOLLOW_UPS.steps[0])
        self.agent.poll("follow_ups").soon(now=True)
        self.agent.take_follow_ups()
        self.assertIn("console:a1", self.agent.sources["internal"].follow_ups.call_args.args[0])

    def test_the_inbox_waits_while_a_task_runs_and_turns_go_on(self) -> None:
        release = threading.Event()
        self.agent.work.handle_task.side_effect = lambda item: release.wait(10)
        self.agent.work.left_messages.return_value = []
        self.agent.work.sessions = mock.Mock(kept=None)
        self.inbox([{"kind": "TASK", "id": "p1", "leaseToken": "l1", "task": {"id": "t1"}}])
        self.agent.step()
        self.assertTrue(self.agent.worker.is_alive())
        self.agent.start_turns = mock.Mock()
        with mock.patch.object(self.agent.worker, "join"):
            self.agent.step()
        self.agent.start_turns.assert_called_once()
        self.assertEqual(len(self.received), 1)
        release.set()
        self.agent.worker.join(5)
        self.agent.step()
        self.agent.tend_memory.assert_any_call(task_ended=True)
        self.assertIsNone(self.agent.worker)
        self.assertEqual(len(self.received), 2)

    def test_messages_the_task_never_took_are_answered_in_a_turn(self) -> None:
        left = self.slack_message("one more thing")
        left.sender = HANNY
        self.agent.work.left_messages.return_value = [left]
        self.agent.task_ended()
        (session,) = self.agent.router.sessions.values()
        self.assertEqual(session.pending, [left])

    def test_messages_the_task_took_are_done_and_kept(self) -> None:
        taken = self.slack_message("use the new logo")
        taken.sender = HANNY
        self.agent.work.taken_messages.return_value = [taken]
        self.agent.take_fed()
        self.slack.done.assert_called_once_with(taken)
        self.assertEqual(self.memory.history("slack:D1")[0]["text"], "use the new logo")

    def test_an_item_that_waited_past_its_lease_is_left_to_come_back(self) -> None:
        now = [1000.0]
        self.inbox([{"kind": "MESSAGE", "id": "first", "leaseToken": "l1", "message": {"id": "m1", "threadKey": "trust:pm", "dedupeKey": "d1", "fromAgentId": "pm", "envelope": {}}},
                    {"kind": "MESSAGE", "id": "late", "leaseToken": "l2", "message": {"id": "m2", "threadKey": "trust:pm", "dedupeKey": "d2", "fromAgentId": "pm", "envelope": {}}}])
        self.agent.keys.open_json.return_value = {"kind": "trust_check", "text": "who is hanny?"}
        #-- the first item takes the whole lease
        self.agent.work.handle_message.side_effect = lambda message: now.__setitem__(0, now[0] + main.LEASE_SECONDS)
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            self.agent.step()
        self.assertEqual([call.args[0]["id"] for call in self.agent.work.handle_message.call_args_list], ["m1"])

    def test_items_after_one_the_worker_took_wait_for_it(self) -> None:
        release = threading.Event()
        self.agent.work.handle_review.side_effect = lambda item: release.wait(10)
        self.inbox([{"kind": "REVIEW", "id": "first", "leaseToken": "l1"}, {"kind": "REVIEW", "id": "next", "leaseToken": "l2"}])
        self.agent.step()
        release.set()
        self.agent.worker.join(5)
        self.assertEqual([call.args[0]["id"] for call in self.agent.work.handle_review.call_args_list], ["first"])
        self.agent.platform.call.assert_any_call("POST", "/agent-runtime/inbox/extend", {"leaseToken": "l2", "leaseSeconds": 60})

    def test_the_inbox_is_asked_without_waiting_and_less_often_while_empty(self) -> None:
        now = [1000.0]
        self.inbox()
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            asked = []
            for _ in range(7):
                self.agent.step()
                inbox = self.agent.poll("inbox")
                asked.append(inbox.left())
                now[0] = inbox.at
        #-- no long poll on the platform: it answers at once
        self.assertEqual({body["waitSeconds"] for body in self.received}, {0})
        self.assertEqual(asked, list(polling.INBOX.steps) + [300, 300])

    def test_between_asks_the_loop_pauses_until_the_next_poll(self) -> None:
        now = [1000.0]
        self.inbox()
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            self.agent.step()
            now[0] += 3
            self.agent.step()
        self.assertEqual(len(self.received), 1)
        #-- the inbox found nothing: the loop waits for its next ask
        self.assertEqual(self.paused, [polling.INBOX.steps[0] - 3])

    def test_a_received_item_or_a_finished_turn_or_task_asks_again_soon(self) -> None:
        now = [1000.0]
        self.inbox([], [], [{"kind": "REVIEW", "id": "r", "leaseToken": "l1"}])
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            inbox = self.agent.poll("inbox")
            self.agent.step()
            now[0] = inbox.at
            self.agent.step()
            self.assertEqual(inbox.left(), 60)
            self.agent.answers_soon()
            self.assertEqual((inbox.left(), inbox.misses), (20, 0))
            now[0] = inbox.at
            self.agent.step()
            #-- something came: more may wait behind it
            self.assertEqual(inbox.left(), 0)
            inbox.found(False)
            self.agent.work.left_messages.return_value = []
            self.agent.task_ended()
            self.assertEqual(inbox.left(), 0)

    def test_follow_ups_back_off_too(self) -> None:
        now = [1000.0]
        self.agent.work.watching.return_value = {"chat:pm:a1"}
        agents = self.agent.sources["internal"]
        agents.seen["chat:pm:a1"] = 1
        self.inbox()
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            for _ in range(3):
                self.agent.take_follow_ups()
                now[0] += 1
        relay = [call for call in self.agent.platform.call.call_args_list if call.args[1] == "/agent-runtime/relay/since"]
        #-- asked once (the first is now), then not again within its first step
        self.assertEqual(len(relay), 1)
        self.assertEqual(self.agent.poll("follow_ups").misses, 1)
        #-- a new conversation: looked for within the first step, not after the backoff grew
        self.agent.poll("follow_ups").found(False)
        self.agent.work.watching.return_value = {"chat:pm:a1", "chat:pm:a2"}
        with mock.patch.object(main.time, "time", side_effect=lambda: now[0]):
            self.agent.take_follow_ups()
            self.assertLessEqual(self.agent.poll("follow_ups").left(), polling.FOLLOW_UPS.steps[0])

    def test_open_sessions_are_kept_for_a_restart(self) -> None:
        del self.agent.keep_sessions
        self.agent.receive(self.slack_message(), self.slack)
        self.agent.keep_sessions()
        kept = json.loads(self.memory.meta("sessions"))
        self.assertEqual(kept[0]["sender"], "hanny@kmc.vn")


class NoChannelBelowTheSourcesTest(unittest.TestCase):
    """Done when: no provider name below the sources, in the flow, the router or the turn."""

    def test_the_flow_names_no_channel(self) -> None:
        import inspect
        import re

        from agent_runtime import routing, turn

        flow = [main.Agent.receive, main.Agent.shared_rules, main.Agent.hold, main.Agent.replay, main.Agent.to_work, main.Agent.run_turn,
                main.Agent.take_on_task, main.Agent.thread_say, main.Agent.take_item, main.Agent.party_of]
        #-- a dict key or an argument named "email" is an address, not the channel
        texts = [inspect.getsource(code) for code in flow] + [inspect.getsource(routing), inspect.getsource(turn)]
        for text in texts:
            self.assertFalse(re.search(r'(?<!get\()["\'](slack|lark|email|console|agent)["\'](?!:)|provider ==|\.raw\b', text), text[:80])


class JobsTest(Base):
    """Recurring work: set in a turn by anyone verified, scheduled here, each slot run once through the flow."""

    NINE = 1_764_900_000_000  # a slot: 2025-12-05 02:00 UTC is 09:00 in Ho Chi Minh City

    def setUp(self) -> None:
        super().setUp()
        self.rows = [{"id": "j1", "cron": "0 9 * * *", "timezone": "Asia/Ho_Chi_Minh", "giver": {"userId": "u1"}, "content": {"sealed": 1},
                      "enabled": True, "createdAt": self.NINE - 3600_000}]
        self.ran, self.taken = [], True

        def call(method, path, body=None, **kwargs):
            if path == "/agent-runtime/jobs" and method == "GET":
                return {"version": 1, "jobs": [dict(row) for row in self.rows]}
            if path.endswith("/run"):
                self.ran.append((path, body["slot"]))
                return {"ran": self.taken}
            if path == "/agent-runtime/jobs" and method == "POST":
                return {**body, "id": "j2", "enabled": True, "createdAt": self.NINE}
            return {}

        self.agent.platform.call.side_effect = call
        self.agent.schedule = main.Schedule(self.agent.platform.call, lambda _: None)
        self.agent.keys.open_json.return_value = {"what": "Summarise yesterday's tasks"}
        self.agent.is_owner_user = lambda user: user == "u1"
        self.agent.owner = {"id": "u1", "emails": ["thong@tamidi.com"]}
        self.slack.token = mock.Mock(return_value="xoxb-1")

    def take(self, at_ms: int) -> None:
        with mock.patch.object(main.time, "time", return_value=at_ms / 1000):
            self.agent.take_jobs()

    def test_a_due_job_runs_once_through_the_flow_as_a_message_from_its_giver(self) -> None:
        self.take(self.NINE - 60_000)
        self.assertEqual(self.ran, [])
        self.take(self.NINE + 60_000)
        self.assertEqual(self.ran, [("/agent-runtime/jobs/j1/run", self.NINE)])
        (session,) = self.agent.router.sessions.values()
        self.assertEqual((session.sender, session.place), ("owner", "job:j1"))
        self.assertIn("Summarise yesterday's tasks", session.pending[0].text)
        #-- the same slot never again, here
        self.take(self.NINE + 120_000)
        self.assertEqual(len(self.ran), 1)
        #-- a restart: the platform's copy says it ran
        self.rows[0]["lastRunAt"] = self.NINE
        self.agent.schedule = main.Schedule(self.agent.platform.call, lambda _: None)
        self.take(self.NINE + 180_000)
        self.assertEqual(len(self.ran), 1)

    def test_a_slot_another_computer_took_doesnt_run_here(self) -> None:
        self.taken = False
        self.take(self.NINE + 60_000)
        self.assertEqual(self.agent.router.sessions, {})
        self.take(self.NINE + 120_000)
        self.assertEqual(len(self.ran), 1)

    def test_a_job_that_cant_be_read_now_keeps_its_slot(self) -> None:
        self.agent.keys.open_json.side_effect = main.KeySocketError("socket down")
        self.take(self.NINE + 60_000)
        self.assertEqual(self.ran, [])
        self.agent.keys.open_json.side_effect = None
        self.take(self.NINE + 120_000)
        self.assertEqual(len(self.ran), 1)

    def test_jobs_not_fetched_are_tried_again_a_minute_later(self) -> None:
        self.agent.platform.call.side_effect = main.PlatformError(503, "UNAVAILABLE", "down")
        self.take(self.NINE)
        self.agent.platform.call.reset_mock()
        self.take(self.NINE + 30_000)
        self.agent.platform.call.assert_not_called()

    def test_jobs_are_fetched_again_when_the_config_says_they_changed(self) -> None:
        self.take(self.NINE - 60_000)
        self.rows.append({**self.rows[0], "id": "j3"})
        self.take(self.NINE - 50_000)
        self.assertNotIn("j3", self.agent.schedule.jobs)
        self.agent.config["jobsVersion"] = 2
        self.take(self.NINE - 40_000)
        self.assertIn("j3", self.agent.schedule.jobs)

    def colleague(self) -> Incoming:
        incoming = self.slack_message("every weekday at 9, send me the open bugs")
        incoming.sender = HANNY
        return incoming

    def set_job(self, args: dict, zone: str = "Asia/Ho_Chi_Minh", at_ms: int | None = None, incoming: Incoming | None = None) -> str:
        """As the turn calls it, at a time (default: an hour before the 9:00 slot), with the zone their Slack profile shows."""
        self.agent.work.team.return_value = {"members": []}
        self.agent.keys.seal_json.return_value = {"sealed": 2}
        with mock.patch.object(main.time, "time", return_value=(at_ms or self.NINE - 3600_000) / 1000), \
                mock.patch("agent_runtime.slack.user_zone", return_value=zone):
            return self.agent.set_job(incoming or self.colleague(), self.slack, args, None)

    def posted(self) -> list[dict]:
        return [call.args[2] for call in self.agent.platform.call.call_args_list if call.args[:2] == ("POST", "/agent-runtime/jobs")]

    def test_a_colleague_sets_a_job_and_gets_its_results_where_they_asked(self) -> None:
        note = self.set_job({"cron": "0 9 * * 1-5", "what": "Send the open bugs"})
        self.assertIn("Set (job j2)", note)
        (posted,) = self.posted()
        self.assertEqual(posted["timezone"], "Asia/Ho_Chi_Minh")
        self.assertEqual(posted["giver"], {"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"})
        sealed = self.agent.keys.seal_json.call_args.args
        self.assertEqual(sealed[0], {"what": "Send the open bugs", "thread": {"slackThread": {"channel": "D1", "threadTs": "s1", "connector": "c1"}}})
        self.assertEqual(sealed[1], "agent-job:t:a1")
        self.assertEqual(self.agent.schedule.jobs["j2"].opened["what"], "Send the open bugs")
        with self.assertRaises(ValueError):
            self.set_job({"cron": "0 9 * * *"})
        with self.assertRaises(ValueError):
            self.set_job({"cron": "0 9 * * *", "once_at": "2025-12-05 10:00", "what": "x"})

    def test_no_job_until_their_time_zone_is_confirmed(self) -> None:
        note = self.set_job({"once_at": "2025-12-05 10:00", "what": "Remind me to get fuel"}, zone="")
        self.assertIn("time zone isn't confirmed", note)
        self.assertEqual(self.posted(), [])
        #-- they say where they are: kept, and it holds from then on, over what a source shows
        with mock.patch.object(main.time, "time", return_value=self.NINE / 1000):
            kept = self.agent.set_timezone(self.colleague(), self.slack, "Asia/Tokyo")
        self.assertIn("Asia/Tokyo", kept)
        self.set_job({"once_at": "2025-12-05 12:00", "what": "Remind me to get fuel"}, zone="Europe/Paris")
        self.assertEqual(self.posted()[0]["timezone"], "Asia/Tokyo")
        with self.assertRaises(ValueError):
            self.agent.set_timezone(self.colleague(), self.slack, "Saigon")

    def test_a_reminder_runs_once_at_its_time_in_their_zone(self) -> None:
        #-- 08:00 in Ho Chi Minh City; "in 30 minutes" is 08:30 there
        note = self.set_job({"once_at": "2025-12-05 08:30", "what": "Remind me to get fuel"})
        (posted,) = self.posted()
        self.assertEqual((posted["cron"], posted["timezone"], posted["once"]), ("30 8 5 12 *", "Asia/Ho_Chi_Minh", True))
        self.assertIn("once, at Fri 05 Dec 2025 08:30", note)

    def test_a_time_that_has_passed_for_them_is_asked_about_not_set(self) -> None:
        #-- 10:19 UTC is 17:19 there: 10:19 has passed today (this was set for next year before)
        note = self.set_job({"once_at": "2025-12-05 07:30", "what": "Remind me to get fuel"})
        self.assertIn("has already passed for them", note)
        self.assertIn("another time zone", note)
        dated = self.set_job({"cron": "30 7 5 12 *", "what": "Remind me to get fuel"})
        self.assertIn("next run would be a year away", dated)
        self.assertEqual(self.posted(), [])
        #-- this minute isn't past (it runs the next minute); a yearly date that is weeks away is a yearly job
        self.set_job({"once_at": "2025-12-05 08:00", "what": "now"})
        self.set_job({"cron": "0 9 1 1 *", "what": "Happy new year"})
        self.assertEqual([posted["cron"] for posted in self.posted()], ["1 8 5 12 *", "0 9 1 1 *"])

    def test_the_turn_is_told_the_time_in_their_zone_or_that_it_isnt_confirmed(self) -> None:
        with mock.patch.object(main.time, "time", return_value=self.NINE / 1000), mock.patch("agent_runtime.slack.user_zone", return_value="Asia/Ho_Chi_Minh"):
            self.assertIn("Now: Fri 05 Dec 2025 09:00 in their time zone Asia/Ho_Chi_Minh (their Slack profile)", self.agent.time_note(self.colleague(), self.slack))
        with mock.patch.object(main.time, "time", return_value=self.NINE / 1000), mock.patch("agent_runtime.slack.user_zone", return_value=""):
            note = self.agent.time_note(self.colleague(), self.slack)
        self.assertIn("Now: Fri 05 Dec 2025 02:00 UTC", note)
        self.assertIn("isn't confirmed", note)

    def test_each_sees_and_cancels_their_own_jobs_and_the_owner_all(self) -> None:
        self.rows.append({**self.rows[0], "id": "j9", "giver": {"provider": "slack", "account": "U9"}, "createdAt": self.NINE})
        colleague = self.colleague()
        listed = self.agent.list_jobs(colleague, self.slack)
        self.assertIn("j9", listed)
        self.assertNotIn("j1", listed)
        with self.assertRaises(ValueError):
            self.agent.cancel_job(colleague, self.slack, "j1")
        owner = Incoming(id="m", provider="internal", place="console:a1", thread="console:a1", text="", sent_at=0, account="u1", sender=OWNER)
        listed = self.agent.list_jobs(owner, self.agent.sources["internal"])
        self.assertIn("j1", listed)
        self.assertIn("j9", listed)
        self.assertIn("Cancelled", self.agent.cancel_job(owner, self.agent.sources["internal"], "j9"))
        self.assertNotIn("j9", self.agent.schedule.jobs)

    def test_work_a_run_takes_on_is_given_by_the_jobs_giver(self) -> None:
        self.take(self.NINE + 60_000)
        (session,) = self.agent.router.sessions.values()
        run = session.pending[0]
        run.sender = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
        self.agent.work.team.return_value = {"members": []}
        self.agent.keys.seal_json.return_value = {"sealed": 3}
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"id": "t9", "level": "REQUEST"}
        self.agent.work.reach_of.return_value = ("console", {})
        self.agent.take_on_task(run, self.agent.sources["job"], {"summary": "Report the bugs", "outcome": ["A report"]})
        body = self.agent.platform.call.call_args.args[2]
        self.assertEqual(body["fromJobId"], "j1")
        self.assertNotIn("giver", body)
        #-- the job's results go to the console: the task reports where it would anyway
        self.assertEqual(self.agent.memory.meta("report:t9", ""), "")

    def test_work_a_run_takes_on_reports_where_the_jobs_results_go(self) -> None:
        #-- the tenant owner's job reports in their Slack direct chat: so does the task a run takes on (it once went to the console)
        self.take(self.NINE + 60_000)
        (session,) = self.agent.router.sessions.values()
        run = session.pending[0]
        run.sender = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
        self.agent.work.team.return_value = {"members": []}
        self.agent.keys.seal_json.return_value = {"sealed": 3}
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"id": "t9", "level": "REQUEST"}
        dm = {"channel": "D0CRC", "threadTs": "17.1", "connector": "sl"}
        self.agent.work.reach_of.return_value = ("slack", dm)
        self.agent.take_on_task(run, self.agent.sources["job"], {"summary": "Review PR #22", "outcome": ["Approved or changes requested"]})
        self.assertEqual(json.loads(self.agent.memory.meta("report:t9", "{}")), {"channel": "slack", "place": dm, "conversation": run.thread})

    def test_work_from_an_agents_job_is_sealed_for_that_agent(self) -> None:
        self.take(self.NINE + 60_000)
        (session,) = self.agent.router.sessions.values()
        run = session.pending[0]
        run.raw = {**run.raw, "giver": {"agentId": "lisa"}}
        self.agent.work.team.return_value = {"members": []}
        self.agent.work.keys_of.return_value = [{"agentId": "lisa", "publicKey": "k"}]
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"id": "t9", "level": "WORK_ITEM"}
        self.agent.take_on_task(run, self.agent.sources["job"], {"summary": "Report the bugs", "outcome": ["A report"]})
        self.assertEqual(self.agent.keys.seal_json.call_args.args[2], [{"agentId": "lisa", "publicKey": "k"}])


class TaskLoopFeedTest(unittest.TestCase):
    """The running task takes the messages triage routed to it at its next step; what it never took goes back."""

    def loop(self) -> TaskLoop:
        work = TaskLoop.__new__(TaskLoop)
        work.log = lambda _: None
        work.running = {"id": "t1", "larkThread": {"chatId": "oc", "rootId": "om"}}
        work.thread_waiting, work.thread_taken, work.thread_lock = [], [], threading.Lock()
        return work

    def test_the_progress_note_says_what_runs_for_how_long_and_its_last_steps(self) -> None:
        import time

        work = self.loop()
        work.summary_of = lambda task: "Fix the login bug"
        work.run_started_at = time.time() - 600
        work.run_captured = [{"tool": "terminal", "input": f"step {index}", "failed": index == 7} for index in range(8)]
        note = work.progress_note()
        self.assertIn("Fix the login bug", note)
        self.assertIn("for 10 minutes so far, 8 steps", note)
        self.assertNotIn("step 1\n", note)
        self.assertIn("- terminal: step 7 (failed)", note)
        self.assertIn("add_to_task", note)
        work.running = None
        self.assertEqual(work.progress_note(), "")

    def test_files_sent_to_the_running_task_land_in_its_workspace(self) -> None:
        import tempfile

        from agent_runtime.llm import Attachment

        work = self.loop()
        work.run_root = tempfile.mkdtemp()
        work.agent = mock.Mock()
        work.agent.files_for_model.return_value = [Attachment("spec.md", "text/markdown", b"# Traceability\n")]
        files = [{"name": "spec.md", "objectKey": "chat/abc", "relay": "r1"}]
        reply = Incoming(id="3", provider="internal", place="internal:talk:1", thread="talk:1", text="", sent_at=0, files=["spec.md"], attachments=files,
                         sender=identity.Sender("agent", "", "eng", "trusted"))
        self.assertTrue(work.feed_message(reply, "a message from Peter"))
        said = work.thread_waiting[0][1]
        self.assertIn("[attached spec.md]", said)
        self.assertIn("message_agent", said)
        self.assertIn("in your workspace: inputs/spec.md", said)
        with open(os.path.join(work.run_root, "inputs", "spec.md"), "rb") as handle:
            self.assertEqual(handle.read(), b"# Traceability\n")

    def test_fed_taken_and_left(self) -> None:
        work = self.loop()
        first = Incoming(id="1", provider="lark", place="lark:oc", thread="lark:oc:om", text="use blue", sent_at=0)
        self.assertTrue(work.feed_message(first, "a Lark group chat"))
        feed = work.run_feed()
        said = feed()
        self.assertIn("use blue", said[0])
        self.assertIn("reply_in_thread", said[0])
        self.assertEqual(work.taken_messages(), [first])
        self.assertEqual(feed(), [])
        second = Incoming(id="2", provider="internal", place="console:a", thread="console:a", text="also", sent_at=0, sender=OWNER)
        work.feed_message(second, "the console chat")
        self.assertIn("reply_owner", work.thread_waiting[0][1])
        self.assertEqual(work.left_messages(), [second])
        work.running = None
        self.assertFalse(work.feed_message(second, "x"))

    def test_the_running_task_and_its_giver_are_a_session(self) -> None:
        work = self.loop()
        work.running = {"id": "t1", "slackThread": {"channel": "C1", "threadTs": "1.0"}, "giver": {"provider": "slack", "account": "U9", "email": "Hanny@kmc.vn"}}
        work.memory = mock.Mock(meta=mock.Mock(return_value="[]"))
        work.summary_of = mock.Mock(return_value="Report the features")
        (session,) = work.work_sessions()
        self.assertEqual((session.kind, session.sender, session.summary), ("task", "hanny@kmc.vn", "Report the features"))
        self.assertEqual(session.refs, {"task:t1", "slack:C1:1.0"})
        work.member = mock.Mock(return_value={"email": "Sally@tamidi.com"})
        self.assertEqual(work.giver_key({"createdByAgentId": "sec"}), "sally@tamidi.com")
        self.assertEqual(work.giver_key({"createdByUserId": "u1"}), "owner")
        self.assertEqual(work.giver_key({"giver": {"provider": "lark", "account": "ou_1"}}), "lark:ou_1")


class OutsideReviewTest(unittest.TestCase):
    """A hand-in of work a person outside the platform gave waits for their word in their thread."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        work = TaskLoop.__new__(TaskLoop)
        work.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "a1", "name": "Lisa", "role": "SECRETARY"})
        work.memory, work.log, work.running = self.memory, (lambda _: None), None
        work.platform, work.seal = mock.Mock(), mock.Mock(return_value={"sealed": 1})
        work.event = mock.Mock()
        self.work = work
        self.task = {"id": "t1", "ref": "r1", "slackThread": {"channel": "C1", "threadTs": "1.0"}, "giver": {"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"}}

    def test_waiting_for_their_review_and_recording_it(self) -> None:
        self.work.await_review(self.task, {"summary": "The report"})
        (session,) = self.work.work_sessions()
        self.assertEqual((session.kind, session.sender, session.thread), ("review", "hanny@kmc.vn", "slack:C1:1.0"))
        self.work.review_for_giver(session.target, "REOPEN", "Add the dates")
        method, path, body = self.work.platform.call.call_args.args
        self.assertEqual((method, path, body["review"]["verdict"], body["review"]["envelope"]), ("PUT", "/agent-runtime/tasks/t1", "REOPEN", {"sealed": 1}))
        self.assertEqual(self.work.seal.call_args.args[0]["feedback"], "Add the dates")
        self.assertEqual(self.work.reviews(), [])

    def test_the_hand_in_asks_them_in_their_thread(self) -> None:
        self.work.agent.thread_say = mock.Mock(return_value=True)
        self.work.note_task, self.work.cfg_role = mock.Mock(), None
        record = {"deliverables": [{"name": "report.md"}], "evidence": [{"criterion": 0, "evidence": "posted"}]}
        self.work.hand_in(self.task, "lease", {"summary": "The report", "outcome": ["A report"]}, record)
        self.assertIn("say whether it's good or what to change", self.work.agent.thread_say.call_args.args[1])
        self.assertEqual(self.work.reviews()[0]["task"], "t1")


if __name__ == "__main__":
    unittest.main()


class AddToTaskTest(Base):
    """One request in several messages (Nathan, 2026-12-10): "fix these", then "review the PRs, merge, release", then "tell
    Lisa when it is released" became three tasks; what a later message adds goes into the work already taken on."""

    OWNER_ON_SLACK = identity.Sender("slack", "thong@tamidi.com", "U1", "trusted", owner=True)

    def setUp(self) -> None:
        super().setUp()
        self.agent.config["role"] = "PROJECT_MANAGER"
        self.tasks = [
            {"id": "t1", "ref": "r1", "kind": "WORK", "status": "WAITING", "ownerAgentId": "a1", "createdByUserId": "u1", "content": {"e": 1}},
            {"id": "t2", "ref": "r2", "kind": "WORK", "status": "IN_PROGRESS", "ownerAgentId": "a1", "giver": {"provider": "slack", "account": "U9"}, "content": {"e": 2}},
            {"id": "t3", "ref": "r3", "kind": "WORK", "status": "READY", "ownerAgentId": "a1", "createdByAgentId": "lisa", "content": {"e": 3}},
            {"id": "t4", "ref": "r4", "kind": "WORK", "status": "REVIEW", "ownerAgentId": "a1", "createdByUserId": "u1", "content": {"e": 4}},
            {"id": "t5", "ref": "r5", "kind": "WORK", "status": "READY", "ownerAgentId": "pm2", "createdByUserId": "u1", "content": {"e": 5}},
        ]
        self.agent.platform.call.side_effect = lambda method, path, body=None, **kwargs: {"tasks": self.tasks} if path == "/agent-runtime/tasks/open" else {}
        summaries = {"t1": "Fix the 8 purchasing issues", "t2": "Write the release notes"}
        self.agent.work.content.side_effect = lambda task: {"summary": summaries.get(task["id"], "x"), "outcome": ["Fixed and merged"], "context": "From Slack"}
        self.agent.work.seal.side_effect = lambda value, context, readers: {"sealed": value, "context": context}

    def message(self, sender: identity.Sender) -> Incoming:
        incoming = self.slack_message("when it's released, tell Lisa")
        incoming.sender = sender
        return incoming

    def test_only_open_work_the_asker_gave_this_agent_is_listed(self) -> None:
        self.assertEqual([item["task"]["id"] for item in self.agent.open_work_of(self.message(self.OWNER_ON_SLACK), self.slack)], ["t1"])
        self.assertEqual([item["task"]["id"] for item in self.agent.open_work_of(self.message(HANNY), self.slack)], ["t2"])
        note = self.agent.open_work_note(self.message(self.OWNER_ON_SLACK), self.slack)
        self.assertIn("- t1 (waiting): Fix the 8 purchasing issues", note)
        self.assertIn("add_to_task", note)

    def test_an_engineer_lists_none(self) -> None:
        self.agent.config["role"] = "ENGINEER"
        self.assertEqual(self.agent.open_work_note(self.message(self.OWNER_ON_SLACK), self.slack), "")

    def test_the_addition_goes_into_the_description_and_is_recorded(self) -> None:
        note = self.agent.add_to_task(self.message(self.OWNER_ON_SLACK), self.slack,
                                      {"task_id": "t1", "outcome": ["Lisa told when it is in production", "Fixed and merged"], "context": "Lisa reports to me on Telegram"})
        (call,) = [call for call in self.agent.platform.call.call_args_list if call.args[1] == "/agent-runtime/tasks/t1/content"]
        body = call.args[2]
        revised = body["content"]["sealed"]
        self.assertEqual(revised["outcome"], ["Fixed and merged", "Lisa told when it is in production"])
        self.assertEqual(revised["context"], "From Slack\n\nAdded later by them: Lisa reports to me on Telegram")
        self.assertEqual(body["content"]["context"], chat_context_of("r1"))
        self.assertEqual(body["added"]["envelope"]["sealed"], {"outcome": ["Lisa told when it is in production"], "context": "Lisa reports to me on Telegram"})
        self.assertIn("Added to", note)
        self.agent.work.feed_message.assert_not_called()

    def test_work_running_now_hears_it(self) -> None:
        self.agent.work.running = {"id": "t2"}
        self.agent.add_to_task(self.message(HANNY), self.slack, {"task_id": "t2", "context": "also the API changes"})
        self.agent.work.feed_message.assert_called_once()

    def test_not_their_work_or_nothing_to_add_is_refused(self) -> None:
        for task_id in ("t2", "t3", "t4", "t5", "nope"):
            with self.assertRaisesRegex(ValueError, "isn't open work they gave you"):
                self.agent.add_to_task(self.message(self.OWNER_ON_SLACK), self.slack, {"task_id": task_id, "context": "x"})
        with self.assertRaisesRegex(ValueError, "nothing to add"):
            self.agent.add_to_task(self.message(self.OWNER_ON_SLACK), self.slack, {"task_id": "t1", "outcome": ["Fixed and merged"]})


def chat_context_of(ref: str) -> str:
    from agent_runtime.tasks import task_context

    return task_context("t", ref, "content")
