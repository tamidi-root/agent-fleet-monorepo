"""Triage (routing.py): for me? and which session. It reads only the generic message, never a channel's fields."""

import unittest
from unittest import mock

from agent_runtime import identity, routing
from agent_runtime.routing import GATHER_MAX_S, IDLE_CLOSE_S, MAX_TURNS, QUIET_S, Router, Session, sender_key
from agent_runtime.sources import Incoming

OWNER = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
HANNY = identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")


def message(text: str = "hi", sender: identity.Sender = HANNY, provider: str = "slack", place: str = "slack:C1", thread: str = "slack:C1:1.0",
            account: str = "U9", **extra) -> Incoming:
    return Incoming(id=extra.pop("id", text), provider=provider, place=place, thread=thread, text=text, sent_at=0, account=account, sender=sender, **extra)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class RouterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock()
        self.ask = mock.Mock(return_value={})
        self.work: list[Session] = []
        self.router = Router(self.ask, lambda: self.work, now=self.clock, log=lambda _: None)

    # -- who -----------------------------------------------------------------------------------------------------

    def test_a_person_is_the_same_sender_on_every_channel(self) -> None:
        self.assertEqual(sender_key(message(sender=OWNER, provider="internal", account="u1")), "owner")
        self.assertEqual(sender_key(message()), "hanny@kmc.vn")
        self.assertEqual(sender_key(message(sender=identity.Sender("lark", "hanny@kmc.vn", "ou_9", trust="trusted"), provider="lark")), "hanny@kmc.vn")
        #-- an email nobody verified isn't who it claims: the account it came from
        self.assertEqual(sender_key(message(sender=identity.Sender("slack", "x@y.z", "U7", "unverified"), account="U7")), "slack:U7")

    # -- step 8.1: for me? ---------------------------------------------------------------------------------------

    def test_for_me_is_asked_only_where_many_talk_and_nothing_points_at_me(self) -> None:
        self.assertEqual(self.router.route(message(group=False)).kind, "chat")
        self.assertEqual(self.router.route(message("hey @lisa", group=True, mentions_me=True, id="m2")).kind, "chat")
        self.ask.assert_not_called()

    def test_a_group_message_not_for_me_goes_nowhere(self) -> None:
        self.ask.return_value = {"for_me": False}
        route = self.router.route(message("lunch?", group=True))
        self.assertEqual(route.kind, "none")
        self.assertEqual(self.router.sessions, {})
        self.assertIn("group conversation", self.ask.call_args.args[0])

    def test_unsure_or_failed_is_for_me(self) -> None:
        self.ask.side_effect = RuntimeError("model down")
        self.assertEqual(self.router.route(message("what about it?", group=True)).kind, "chat")

    def test_a_reply_in_my_own_conversation_is_for_me_without_asking(self) -> None:
        first = self.router.route(message("start", group=False))
        self.ask.reset_mock()
        self.clock.now += QUIET_S + 1
        self.router.ready(0)
        route = self.router.route(message("and this", group=True, reply_to="slack:C1:1.0", id="m2"))
        self.assertIs(route.session, first.session)
        self.ask.assert_not_called()

    # -- step 8.2: which session ---------------------------------------------------------------------------------

    def test_the_first_message_opens_a_session_without_a_model_call(self) -> None:
        route = self.router.route(message("hello", group=False))
        self.assertEqual((route.kind, route.why), ("chat", "new"))
        self.assertEqual((route.session.sender, route.session.place, route.session.thread), ("hanny@kmc.vn", "slack:C1", "slack:C1:1.0"))
        self.ask.assert_not_called()

    def test_messages_in_a_row_are_one_session_without_asking(self) -> None:
        first = self.router.route(message("can you", group=False, id="1"))
        self.clock.now += 3
        second = self.router.route(message("check the release", group=False, id="2"))
        self.assertIs(first.session, second.session)
        self.assertEqual(second.why, "in a row")
        self.assertEqual([item.id for item in first.session.pending], ["1", "2"])
        self.ask.assert_not_called()

    def test_a_link_settles_it(self) -> None:
        first = self.router.route(message("one", group=False, thread="slack:C1:1.0"))
        first.session.pending.clear()
        other = self.router.route(message("two", group=False, thread="slack:C1:5.0", reply_to="slack:C1:1.0", id="b"))
        self.assertIs(other.session, first.session)
        self.assertEqual(other.why, "linked")

    def test_one_to_one_with_only_chats_open_joins_the_newest_without_asking(self) -> None:
        first = self.router.route(message("the release notes", group=False, id="1"))
        first.session.pending.clear()
        self.clock.now += 30
        picked = self.router.route(message("lunch on friday?", group=False, id="2"))
        self.assertIs(picked.session, first.session)
        self.assertEqual(picked.why, "one to one")
        self.ask.assert_not_called()

    def test_one_to_one_with_work_open_still_asks(self) -> None:
        first = self.router.route(message("hi", group=False, id="1"))
        first.session.pending.clear()
        self.work.append(Session(id="q-t1", sender="hanny@kmc.vn", place="", thread="task:t1", kind="question", summary="Which date?", refs={"task:t1"}))
        self.ask.return_value = {"session": 1}
        picked = self.router.route(message("the 5th", group=False, id="2"))
        self.assertEqual((picked.kind, picked.why), ("work", "relevant"))

    def test_with_open_sessions_the_small_model_picks_one_or_new(self) -> None:
        first = self.router.route(message("the release notes", group=True, mentions_me=True, id="1"))
        first.session.pending.clear()
        first.session.said.append(("you", "I'll write them"))
        self.ask.return_value = {"session": 0}
        picked = self.router.route(message("add the date to them", group=True, mentions_me=True, id="2"))
        self.assertIs(picked.session, first.session)
        self.assertEqual(picked.why, "relevant")
        listing = self.ask.call_args.args[1]
        self.assertIn("I'll write them", listing)
        self.assertIn("add the date to them", listing)
        picked.session.pending.clear()
        self.ask.return_value = {"session": "new"}
        fresh = self.router.route(message("lunch on friday?", group=True, mentions_me=True, id="3"))
        self.assertIsNot(fresh.session, first.session)

    def test_a_nonsense_pick_or_a_failure_is_a_new_session(self) -> None:
        first = self.router.route(message("a", group=True, mentions_me=True, id="1"))
        first.session.pending.clear()
        self.ask.return_value = {"session": 7}
        self.assertIsNot(self.router.route(message("b", group=True, mentions_me=True, id="2")).session, first.session)

    def test_sessions_are_per_sender_and_a_chat_per_place(self) -> None:
        mine = self.router.route(message("hi", group=False, id="1"))
        mine.session.pending.clear()
        theirs = self.router.route(message("hi", sender=identity.Sender("slack", "peter@kmc.vn", "U8", "trusted"), account="U8", group=False, id="2"))
        self.assertIsNot(mine.session, theirs.session)
        #-- the same person elsewhere: no chat of theirs there, so no model call
        elsewhere = self.router.route(message("hi", place="lark:oc_1", thread="lark:oc_1", provider="lark", group=False, id="3"))
        self.assertIsNot(elsewhere.session, mine.session)
        self.ask.assert_not_called()

    def test_work_under_way_is_a_candidate_anywhere(self) -> None:
        task = Session(id="task-t1", sender="owner", place="", thread="task:t1", kind="task", summary="Report the features", refs={"task:t1"})
        self.work.append(task)
        linked = self.router.route(message("also add the dates", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1",
                                           reply_to="task:t1"))
        self.assertEqual((linked.kind, linked.session), ("work", task))
        self.ask.return_value = {"session": 0}
        picked = self.router.route(message("include Peter's work too", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1", id="2"))
        self.assertEqual((picked.kind, picked.session), ("work", task))
        self.assertIn("a task they gave, running now: Report the features", self.ask.call_args.args[1])

    def test_a_question_waiting_for_them_and_a_hand_in_waiting_for_review(self) -> None:
        question = Session(id="ask-h1", sender="hanny@kmc.vn", place="", thread="lark:oc_1:om_1", kind="question", summary="Which project?", refs={"lark:oc_1:om_1"})
        review = Session(id="review-t2", sender="hanny@kmc.vn", place="", thread="slack:C1:1.0", kind="review", summary="The report", refs={"slack:C1:1.0"})
        self.work.extend([question, review])
        self.assertIs(self.router.route(message("prochain", provider="lark", reply_to="lark:oc_1:om_1", place="lark:oc_1")).session, question)
        self.assertIs(self.router.route(message("looks good", reply_to="slack:C1:1.0", id="2")).session, review)

    def test_in_a_thread_with_a_chat_a_question_waiting_there_takes_the_reply(self) -> None:
        #-- Nathan (2026-12-10): asked about the PRs in the Slack thread the request came from; the answer went to the chat
        chat = self.router.route(message("review the PRs, then release", group=False, id="1")).session
        chat.refs.add("slack:C1:1.0")
        question = Session(id="ask-h1", sender="hanny@kmc.vn", place="", thread="slack:C1:1.0", kind="question", summary="Which PR?", refs={"slack:C1:1.0"})
        self.work.append(question)
        route = self.router.route(message("wait for the engineers' PRs", reply_to="slack:C1:1.0", id="2"))
        self.assertEqual((route.kind, route.session), ("work", question))
        self.ask.assert_not_called()

    def test_two_questions_in_one_thread_the_model_picks(self) -> None:
        first = Session(id="ask-h1", sender="hanny@kmc.vn", place="", thread="slack:C1:1.0", kind="question", summary="Which PR?", refs={"slack:C1:1.0"})
        second = Session(id="ask-h2", sender="hanny@kmc.vn", place="", thread="slack:C1:1.0", kind="question", summary="Which repo?", refs={"slack:C1:1.0"})
        self.work.extend([first, second])
        self.ask.return_value = {"session": 1}
        self.assertIs(self.router.route(message("supply-chain/erp", reply_to="slack:C1:1.0")).session, second)
        self.ask.return_value = {"session": "new"}
        self.assertIs(self.router.route(message("hmm", reply_to="slack:C1:1.0", id="2")).session, first)

    # -- turns ---------------------------------------------------------------------------------------------------

    def test_a_turn_starts_after_quiet_or_at_the_latest_after_the_gathering_limit(self) -> None:
        route = self.router.route(message("one", group=False, id="1"))
        self.assertEqual(self.router.ready(0), [])
        self.assertTrue(self.router.waiting())
        self.clock.now += QUIET_S
        ready = self.router.ready(0)
        self.assertEqual([(session, [item.id for item in batch]) for session, batch in ready], [(route.session, ["1"])])
        self.assertTrue(route.session.running)
        self.assertFalse(self.router.waiting())

        other = self.router.route(message("x", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1", id="a"))
        for second in range(GATHER_MAX_S):
            self.clock.now += 1
            self.router.route(message(f"more {second}", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1", id=f"a{second}"))
            if self.router.ready(1):
                break
        self.assertTrue(other.session.running)
        self.assertLessEqual(self.clock.now - other.session.first_pending, GATHER_MAX_S)

    def test_at_most_three_turns_at_once(self) -> None:
        for index in range(MAX_TURNS + 1):
            self.router.route(message("hi", sender=identity.Sender("slack", f"p{index}@x.io", f"U{index}", "trusted"), account=f"U{index}", group=False, id=str(index)))
        self.clock.now += QUIET_S
        self.assertEqual(len(self.router.ready(0)), MAX_TURNS)
        self.assertEqual(self.router.running_turns(), MAX_TURNS)
        self.assertEqual(self.router.ready(self.router.running_turns()), [])

    def test_later_messages_are_fed_into_the_running_turn_and_late_ones_start_the_next(self) -> None:
        route = self.router.route(message("one", group=False, id="1"))
        self.clock.now += QUIET_S
        (session, _), = self.router.ready(0)
        fed = self.router.route(message("and two", group=False, id="2"))
        self.assertIs(fed.session, session)
        self.assertEqual(fed.why, "into the running turn")
        self.ask.assert_not_called()
        self.assertEqual([item.id for item in self.router.take_fed(session)], ["2"])
        self.router.route(message("and three", group=False, id="3"))
        left = self.router.turn_ended(session, "done")
        self.assertEqual([item.id for item in left], ["3"])
        self.assertEqual([item.id for item in session.pending], ["3"])
        self.assertIn(("you", "done"), session.said)
        self.assertIs(route.session, session)

    def test_another_senders_message_never_joins_the_running_turn(self) -> None:
        self.router.route(message("one", group=False, id="1"))
        self.clock.now += QUIET_S
        (session, _), = self.router.ready(0)
        peter = self.router.route(message("me too", sender=identity.Sender("slack", "peter@kmc.vn", "U8", "trusted"), account="U8", group=False, id="2"))
        self.assertIsNot(peter.session, session)
        self.assertEqual(session.fed, [])

    def test_a_quiet_session_closes_and_a_busy_one_stays(self) -> None:
        quiet = self.router.route(message("one", group=False, id="1")).session
        self.clock.now += QUIET_S
        self.router.ready(0)
        self.router.turn_ended(quiet, "hi")
        busy = self.router.route(message("x", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1", id="2")).session
        self.clock.now += IDLE_CLOSE_S
        self.assertEqual(self.router.close_idle(), [quiet])
        self.assertEqual(list(self.router.sessions.values()), [busy])

    def test_watching_the_open_conversations(self) -> None:
        self.router.route(message("one", group=False, id="1"))
        self.assertEqual(self.router.watching(), {"slack:C1:1.0"})

    def test_a_message_answered_in_a_turn_whatever_else_it_is(self) -> None:
        first = self.router.chat_for(message("prochain", group=False, id="1"))
        self.assertEqual(first.kind, "chat")
        again = self.router.chat_for(message("thanks", group=False, id="2"))
        self.assertIs(again.session, first.session)

    def test_open_sessions_survive_a_restart(self) -> None:
        route = self.router.route(message("one", sender=OWNER, provider="internal", place="console:a", thread="console:a", account="u1", group=False))
        route.session.project, route.session.party = "p1", "the owner"
        kept = self.router.snapshot()
        restored = Router(self.ask, now=self.clock, log=lambda _: None)
        restored.restore(kept + [{"broken": True}])
        session = restored.sessions[route.session.id]
        self.assertEqual((session.sender, session.thread, session.owner, session.project, session.started_at), ("owner", "console:a", True, "p1", 1000.0))
        self.assertEqual(session.pending, [])

    def test_the_router_never_reads_a_channel(self) -> None:
        import inspect

        source = inspect.getsource(routing)
        for word in ("slack", "lark", "email", "console", "agent"):
            self.assertNotIn(f'"{word}', source)
        self.assertNotIn(".raw", source)
        self.assertNotIn(".provider ==", source)


if __name__ == "__main__":
    unittest.main()
