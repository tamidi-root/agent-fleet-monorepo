"""A conversation per chat (inner.Sessions), and the workspaces of the chats tasks came from."""

import os
import tempfile
import time
import unittest
from unittest import mock

import openhands.sdk
import openhands.sdk.context.condenser

from agent_runtime.inner import Finisher, Session, Sessions, TurnSessions, run_agent
from routed_tools import RoutedTools
from agent_runtime import inner
from agent_runtime.llm import Provider
from agent_runtime.tasks import prune_thread_workspaces, thread_key

PROVIDER = Provider("ANTHROPIC", ["claude-sonnet-5-5"])


class FakeSession:
    def __init__(self, key, signature="s", uses_browser=True, used_at=None) -> None:
        self.key, self.signature, self.uses_browser = key, signature, uses_browser
        self.workdir = f"/w/{key}"
        self.used_at = time.time() if used_at is None else used_at
        self.closed = False

    def close(self) -> None:
        self.closed = True


class SessionsTest(unittest.TestCase):
    def test_the_same_chat_continues_its_conversation(self) -> None:
        sessions = Sessions()
        kept = FakeSession("lark:oc_1")
        sessions.keep(kept)
        self.assertIs(sessions.claim("lark:oc_1", "s", True), kept)
        #-- taken: the run owns it until it is kept again
        self.assertIsNone(sessions.kept)
        self.assertFalse(kept.closed)

    def test_the_same_chat_with_other_tools_starts_afresh(self) -> None:
        sessions = Sessions()
        kept = FakeSession("lark:oc_1")
        sessions.keep(kept)
        self.assertIsNone(sessions.claim("lark:oc_1", "other", False))
        self.assertTrue(kept.closed)

    def test_another_chat_with_the_browser_closes_it_one_without_leaves_it(self) -> None:
        sessions = Sessions()
        kept = FakeSession("lark:oc_1")
        sessions.keep(kept)
        #-- a review (no browser) runs beside it
        self.assertIsNone(sessions.claim(None, "review", False))
        self.assertIs(sessions.kept, kept)
        #-- other work with the browser: the agent has one browser
        self.assertIsNone(sessions.claim("slack:C1:1.1", "s", True))
        self.assertTrue(kept.closed)
        self.assertIsNone(sessions.kept)

    def test_an_idle_one_is_reaped_and_not_continued(self) -> None:
        sessions = Sessions(idle_s=60)
        idle = FakeSession("lark:oc_1")
        sessions.keep(idle)
        idle.used_at = time.time() - 120
        self.assertIsNone(sessions.claim("lark:oc_1", "s", True))
        self.assertTrue(idle.closed)

        fresh = FakeSession("lark:oc_2")
        sessions.keep(fresh)
        sessions.reap()
        self.assertFalse(fresh.closed)
        fresh.used_at = time.time() - 120
        sessions.reap()
        self.assertTrue(fresh.closed)
        self.assertIsNone(sessions.kept)

    def test_keeping_another_closes_the_one_kept(self) -> None:
        sessions = Sessions()
        first, second = FakeSession("a"), FakeSession("b")
        sessions.keep(first)
        sessions.keep(second)
        self.assertTrue(first.closed)
        self.assertIs(sessions.kept, second)
        sessions.close_all()
        self.assertTrue(second.closed)

    # -- the turns' conversations, one per chat (design/agent-loop-plan.md §2.4) -----------------------------------------

    def test_turns_keep_a_conversation_per_chat_the_oldest_closed_first(self) -> None:
        sessions = TurnSessions(most=2)
        old, mid, new = (FakeSession(key, uses_browser=False, used_at=at) for key, at in (("a", 1), ("b", 2), ("c", 3)))
        for item in (old, mid, new):
            sessions.keep(item)
        self.assertTrue(old.closed)
        self.assertEqual(sorted(sessions.kept), ["b", "c"])
        self.assertIs(sessions.claim("c", "s", False), new)
        self.assertIsNone(sessions.claim("c", "s", False))

    def test_a_turn_with_other_tools_or_the_browser_starts_afresh(self) -> None:
        sessions = TurnSessions()
        kept = FakeSession("a", uses_browser=False)
        sessions.keep(kept)
        self.assertIsNone(sessions.claim("a", "other", False))
        self.assertTrue(kept.closed)
        browsing = FakeSession("b", uses_browser=True)
        sessions.keep(browsing)
        #-- one that used the browser isn't kept: the profile is free for the next run
        self.assertTrue(browsing.closed)
        self.assertEqual(sessions.kept, {})

    def test_a_closed_chat_closes_its_conversation(self) -> None:
        sessions = TurnSessions()
        kept = FakeSession("a", uses_browser=False)
        sessions.keep(kept)
        sessions.close("a")
        self.assertTrue(kept.closed)

    def test_a_session_calls_the_current_runs_tools(self) -> None:
        session = Session("k", "s", tempfile.mkdtemp(), False)
        session.tools = {"hand_in": lambda args: f"run 2: {args['x']}"}
        self.assertEqual(session.call("hand_in", {"x": 1}), "run 2: 1")
        self.assertIn("isn't part of", session.call("ask_giver", {}))
        session.close()
        self.assertFalse(os.path.exists(session.screens))


class FakeState:
    execution_status = "finished"


class FakeConversation:
    made: list["FakeConversation"] = []
    script: list = []

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        self.sent: list = []
        self.closed = False
        self.state = FakeState()
        FakeConversation.made.append(self)

    def send_message(self, message) -> None:
        self.sent.append(message)

    def run(self) -> None:
        if FakeConversation.script:
            FakeConversation.script.pop(0)()

    def close(self) -> None:
        self.closed = True

    def pause(self) -> None:
        pass


class RunAgentSessionTest(unittest.TestCase):
    """run_agent with OpenHands faked: what is kept between runs, and that each run's tools are its own."""

    def setUp(self) -> None:
        FakeConversation.made, FakeConversation.script = [], []
        self.tools = RoutedTools(lambda: FakeConversation.made[-1])


        spend = iter(range(100))
        self.patches = [
            mock.patch.object(openhands.sdk, "Conversation", FakeConversation),
            mock.patch.object(openhands.sdk, "Agent", lambda **kwargs: kwargs),
            mock.patch.object(openhands.sdk.context.condenser, "LLMSummarizingCondenser", lambda **kwargs: kwargs),
            mock.patch.object(inner, "_custom_tool", self.tools.custom_tool),
            mock.patch.object(inner, "_file_editor_tool", lambda: "fleet_file_editor"),
            mock.patch.object(inner, "make_llm", lambda *args: object()),
            #-- every run_cost reading costs one more dollar: a run's cost is what it added, not the conversation's total
            mock.patch.object(inner, "run_cost", lambda provider, llm: float(next(spend))),
            mock.patch.object(inner, "browser_available", lambda: False),
        ]
        for patch in self.patches:
            patch.start()
        self.workdir = tempfile.mkdtemp()

    def tearDown(self) -> None:
        for patch in self.patches:
            patch.stop()

    def run_once(self, sessions, key, check=lambda args: None, brief="Do it."):
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, check)
        FakeConversation.script.append(lambda: self.tools["hand_in"]({"note": brief}))
        ended: dict = {}
        result, cost = run_agent(PROVIDER, "m", "c", "system", brief, self.workdir, [finisher], ended=ended, sessions=sessions, session_key=key)
        return result, cost, ended

    def test_a_follow_up_from_the_same_chat_continues_the_conversation(self) -> None:
        sessions = Sessions()
        first, _, ended = self.run_once(sessions, "lark:oc_1", brief="Sign in to Lark.")
        self.assertEqual(first, {"tool": "hand_in", "note": "Sign in to Lark."})
        self.assertFalse(ended["continued"])
        self.assertEqual(len(FakeConversation.made), 1)
        conversation = FakeConversation.made[0]
        self.assertFalse(conversation.closed)

        #-- the next task's check is its own: the tool the conversation has calls this run's finisher
        second, cost, ended = self.run_once(sessions, "lark:oc_1", check=lambda args: None, brief="Enter the code 679989.")
        self.assertEqual(second, {"tool": "hand_in", "note": "Enter the code 679989."})
        self.assertTrue(ended["continued"])
        self.assertEqual(len(FakeConversation.made), 1)
        self.assertIn("same chat", conversation.sent[-1])
        self.assertIn("Enter the code 679989.", conversation.sent[-1])
        #-- the second run's two models read 4+5 before and 6+7 after: it added 4 (the conversation's total is 13)
        self.assertEqual(cost, 4.0)

    def test_a_refused_hand_in_is_this_runs_check(self) -> None:
        sessions = Sessions()
        self.run_once(sessions, "lark:oc_1")
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: "no proof")
        answers = []
        FakeConversation.script.append(lambda: answers.append(self.tools["hand_in"]({"note": "x"})))
        FakeConversation.script.append(lambda: None)
        result, _ = run_agent(PROVIDER, "m", "c", "system", "again", self.workdir, [finisher], sessions=sessions, session_key="lark:oc_1")
        self.assertIsNone(result)
        self.assertEqual(answers, ["Not accepted: no proof"])

    def test_a_continued_turn_sends_its_next_message_as_it_is(self) -> None:
        sessions = TurnSessions()
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)
        for brief in ("first", "second"):
            FakeConversation.script.append(lambda: self.tools["hand_in"]({"note": "ok"}))
            run_agent(PROVIDER, "m", "c", "system", f"history + {brief}", self.workdir, [finisher], sessions=sessions, session_key="chat-1",
                      brief_continued=f"only {brief}", browser=False)
        conversation = FakeConversation.made[0]
        self.assertEqual(len(FakeConversation.made), 1)
        #-- a fresh start names its folder (the tools don't: they are the same for every run)
        self.assertEqual(conversation.sent[0], f"Your working folder: {self.workdir}\n\nhistory + first")
        self.assertEqual(conversation.sent[-1], "only second")

    def test_out_of_steps_it_gets_a_few_more_only_to_hand_in(self) -> None:
        #-- the second run after the step limit was a full one: it went on working and ended the same way, nothing handed in
        from openhands.sdk.event.conversation_error import ConversationErrorEvent
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)
        limit = lambda: FakeConversation.made[-1].kwargs["callbacks"][0](  # noqa: E731
            ConversationErrorEvent(source="environment", code="MaxIterationsReached", detail="Agent reached maximum iterations limit (80)."))
        FakeConversation.script.append(limit)
        wrap_up: list = []
        FakeConversation.script.append(lambda: (wrap_up.append((FakeConversation.made[-1].max_iteration_per_run, FakeConversation.made[-1].sent[-1])),
                                                self.tools["hand_in"]({"note": "criterion 1 left: the scanner tests"})))
        ended: dict = {}
        result, _ = run_agent(PROVIDER, "m", "c", "system", "Review the PR.", self.workdir, [finisher], ended=ended)
        self.assertEqual(result, {"tool": "hand_in", "note": "criterion 1 left: the scanner tests"})
        steps, message = wrap_up[0]
        self.assertEqual(steps, inner.WRAP_UP_STEPS)
        self.assertIn("used all 80 of your steps", message)
        self.assertIn("start nothing new", message)
        self.assertTrue(ended["wrap_up"])

    def test_without_a_chat_the_conversation_closes_with_the_run(self) -> None:
        sessions = Sessions()
        self.run_once(sessions, None)
        self.assertTrue(FakeConversation.made[0].closed)
        self.assertIsNone(sessions.kept)

    def test_a_failed_run_is_not_kept(self) -> None:
        sessions = Sessions()
        FakeConversation.script.append(lambda: (_ for _ in ()).throw(RuntimeError("model down")))
        with self.assertRaises(RuntimeError):
            run_agent(PROVIDER, "m", "c", "system", "Do it.", self.workdir, [], sessions=sessions, session_key="lark:oc_1")
        self.assertTrue(FakeConversation.made[0].closed)
        self.assertIsNone(sessions.kept)


class RunAgentSkillsTest(RunAgentSessionTest):
    """The skills a run loads itself (design/skill-loading-plan.md): handed to OpenHands, read through invoke_skill."""

    def test_skills_are_listed_for_invoke_skill_and_the_loaded_ones_reported(self) -> None:
        skills = [{"skillId": "backend", "version": 3, "description": "Server code: APIs, services. " + "x" * 300, "instructions": "# Backend\nTest it."},
                  {"skillId": "t-review-a1b2c3", "version": 1, "description": "How we review", "instructions": "Two approvals."},
                  {"skillId": "unreadable", "version": 1, "description": "A company skill not opened yet", "instructions": ""}]
        finisher = Finisher("hand_in", "Hand it in", {"note": (str, "A note")}, lambda args: None)

        def work() -> None:
            FakeConversation.made[0].state.invoked_skills = ["backend"]
            self.tools["hand_in"]({"note": "done"})

        FakeConversation.script.append(work)
        ended: dict = {}
        run_agent(PROVIDER, "m", "c", "system", "Do it.", self.workdir, [finisher], ended=ended, skills=skills)
        context = FakeConversation.made[0].kwargs["agent"]["agent_context"]
        #-- an unreadable one (no instructions) isn't offered; the description is the platform's one line
        self.assertEqual([(skill.name, skill.content, skill.is_agentskills_format) for skill in context.skills],
                         [("backend", "# Backend\nTest it.", True), ("t-review-a1b2c3", "Two approvals.", True)])
        self.assertEqual(len(context.skills[0].description), inner.SKILL_DESCRIPTION_MAX)
        self.assertIn("<available_skills>", context.get_system_message_suffix())
        self.assertEqual(ended["skills_loaded"], ["backend"])

    def test_a_run_without_skills_offers_none(self) -> None:
        _, _, ended = self.run_once(None, None)
        self.assertEqual(FakeConversation.made[0].kwargs["agent"]["agent_context"].skills, [])
        self.assertEqual(ended["skills_loaded"], [])


class ThreadKeyTest(unittest.TestCase):
    def test_the_chat_a_task_came_from(self) -> None:
        self.assertEqual(thread_key({"larkThread": {"chatId": "oc_1", "rootId": "om_9"}, "projectId": "p1"}, "steve"), "lark:oc_1|p1")
        self.assertEqual(thread_key({"slackThread": {"channel": "C1", "threadTs": "1.1"}}, "steve"), "slack:C1:1.1|general")
        self.assertEqual(thread_key({"fromMessageId": "m1", "projectId": "p1"}, "steve"), "console:steve|p1")
        #-- the same chat on another project is another conversation (no cross-context between projects)
        self.assertNotEqual(thread_key({"fromMessageId": "m2", "projectId": "p2"}, "steve"), thread_key({"fromMessageId": "m1", "projectId": "p1"}, "steve"))
        #-- work another agent gave out has no chat of its own
        self.assertIsNone(thread_key({"createdByAgentId": "peter"}, "steve"))

    def test_old_chat_workspaces_are_pruned_and_the_open_one_kept(self) -> None:
        state = tempfile.mkdtemp()
        root = os.path.join(state, "work", "threads")
        old, open_one, recent = (os.path.join(root, name) for name in ("old", "open", "recent"))
        for path in (old, open_one, recent):
            os.makedirs(path)
            with open(os.path.join(path, "notes.md"), "w") as handle:
                handle.write("x")
        long_ago = time.time() - 30 * 86400
        for path in (old, open_one):
            os.utime(os.path.join(path, "notes.md"), (long_ago, long_ago))
        self.assertEqual(prune_thread_workspaces(state, {open_one}, days=14), 1)
        self.assertFalse(os.path.exists(old))
        self.assertTrue(os.path.exists(open_one))
        self.assertTrue(os.path.exists(recent))


if __name__ == "__main__":
    unittest.main()
