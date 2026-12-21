"""The agent turn (turn.py): one model run that answers and acts through tools, scoped by who is asking."""

import os
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity
from agent_runtime.asked_for import AskedFor
from agent_runtime.inner import Helper
from agent_runtime.memory import ANY_PROJECT, Memory
from agent_runtime.routing import Router, Session
from agent_runtime.sources import Incoming
from agent_runtime.turn import TURN_BUDGET_USD, TURN_STEPS, Scope, Turns

OWNER = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
COLLEAGUE = identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")


def helper(name: str) -> Helper:
    return Helper(name, f"{name}.", {}, lambda args: name)


class TurnTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        work = mock.Mock(state_dir=self.dir.name, running=None)
        work.owner_helpers.return_value = []
        work.memory_helpers.return_value = [helper("memory_search"), helper("recent_search"), helper("memory_write")]
        work.knowledge_helpers.return_value = [helper("knowledge_read"), helper("knowledge_write")]
        work.platform_helpers.return_value = [helper("list_projects")]
        work.identity_helpers.return_value = [helper("disclosure_log")]
        work.profile_helper.return_value = helper("my_profile")
        work.message_agent_helper.return_value = helper("message_agent")
        work.file_helper.return_value = helper("read_file")
        work.recall_in.return_value = ANY_PROJECT
        work.run_budget.return_value = 5.0
        self.source = mock.Mock(tone_for=mock.Mock(return_value="Reply as a Slack message."), signed_in=False, jobs_set_here=True, answers_always=mock.Mock(return_value=False), project_hints=mock.Mock(return_value=(None, None)), fixed_project=mock.Mock(return_value=None), own_job=mock.Mock(return_value=""))
        self.console = mock.Mock(tone_for=mock.Mock(return_value="Console."), signed_in=True, jobs_set_here=True, answers_always=mock.Mock(return_value=True), project_hints=mock.Mock(return_value=(None, None)), fixed_project=mock.Mock(return_value=None), own_job=mock.Mock(return_value=""))
        self.agent = SimpleNamespace(
            config={"tenantId": "t", "agentId": "a1", "name": "Lisa", "role": "SECRETARY"}, memory=self.memory, work=work, owner={"id": "u1"},
            connectors=mock.Mock(offered=[], mcp_config=mock.Mock(return_value={})), platform=mock.Mock(), keys=mock.Mock(),
            chat_project=mock.Mock(return_value=ANY_PROJECT), system_prompt=mock.Mock(return_value=["stable", "this chat", "this message"]),
            provider=mock.Mock(return_value=SimpleNamespace(type="ANTHROPIC", models=["claude-sonnet-5-5", "claude-haiku-5-5"])),
            add_spend=mock.Mock(), secrets=mock.Mock(return_value=[]), files_for_model=mock.Mock(return_value=[]), task_note=mock.Mock(return_value=""), open_work_note=mock.Mock(return_value=""), waiting_on_owner_note=mock.Mock(return_value=""), secretarys_word=mock.Mock(return_value=False), settle_task=mock.Mock(return_value="Recorded."), add_to_task=mock.Mock(return_value="Added."), time_note=mock.Mock(return_value="Now: Sun 06 Dec 2026 16:49."),
            party_of=lambda incoming: "the owner" if incoming.sender.owner else "Hanny <hanny@kmc.vn>", take_on_task=mock.Mock(return_value="Recorded."),
            tend_memory=mock.Mock(), sources={}, browser_free=mock.Mock(acquire=mock.Mock(return_value=True)), log=lambda _: None,
        )
        self.agent.finish = mock.Mock()
        self.agent.sources = {"internal": self.console, "slack": self.source}
        self.turns = Turns(self.agent)
        self.router = Router(mock.Mock(), log=lambda _: None)
        patch = mock.patch("agent_runtime.inner.browser_available", return_value=True)
        patch.start()
        self.addCleanup(patch.stop)

    def message(self, text: str = "what's the status?", sender: identity.Sender = COLLEAGUE, **extra) -> Incoming:
        provider = "internal" if sender.owner else "slack"
        return Incoming(id=extra.pop("id", "m1"), provider=provider, place=f"{provider}:x", thread=f"{provider}:x:1", text=text, sent_at=int(time.time() * 1000),
                        account=sender.account_id, sender=sender, **extra)

    def run_turn(self, batch: list[Incoming], result: dict | None, ended: dict | None = None):
        session = self.router.new("who", batch[0])

        def run(*args, **kwargs):
            kwargs["ended"].update(ended or {})
            self.ran = (args, kwargs)
            return result, 0.02

        self.turns.run_agent = mock.Mock(side_effect=run)
        return session, self.turns.run(session, batch, self.agent.sources[batch[0].provider], self.router)

    # -- scope ---------------------------------------------------------------------------------------------------

    def test_scope_by_asker(self) -> None:
        self.assertEqual(Scope.of(OWNER), Scope(owner=True, private=True, tools="all"))
        self.assertEqual(Scope.of(COLLEAGUE), Scope(owner=False, private=False, tools="read_only"))
        #-- the owner's email on a channel nobody verified is not the owner
        self.assertEqual(Scope.of(identity.Sender("slack", "thong@tamidi.com", "U1", "unverified", owner=True)).tools, "read_only")

    def test_a_colleague_gets_look_ups_take_on_task_jobs_reply_and_no_reply(self) -> None:
        self.run_turn([self.message()], {"tool": "reply", "text": "All on track."})
        kwargs = self.ran[1]
        names = {h.name for h in kwargs["helpers"]}
        #-- read_file among the look-ups: a colleague's files are read without a terminal
        self.assertIn("read_file", names)
        self.assertEqual(names, {"memory_search", "recent_search", "knowledge_read", "read_file", "list_projects", "message_agent", "take_on_task", "add_to_task", "say_now", "set_job", "set_timezone", "list_jobs", "cancel_job", "prefer_channel"})
        self.assertEqual(kwargs["toolset"], "review")
        self.assertFalse(kwargs["browser"])
        self.assertEqual({f.name for f in self.ran[0][6]}, {"reply", "no_reply"})
        #-- no private memory: the pseudo-task isn't the owner's
        self.assertNotIn("createdByUserId", self.agent.work.memory_helpers.call_args.args[0])

    def test_the_owner_gets_every_tool_private_memory_and_their_own(self) -> None:
        self.run_turn([self.message("keep this rule", OWNER)], {"tool": "reply", "text": "Kept."})
        kwargs = self.ran[1]
        names = {h.name for h in kwargs["helpers"]}
        self.assertTrue({"memory_write", "knowledge_write", "disclosure_log", "my_profile", "take_on_task", "set_rule", "vouch_for", "write_down", "set_job", "message_agent"} <= names)
        self.assertEqual(kwargs["toolset"], "manager")
        #-- nothing points at the web: no browser, and the turn may ask for it
        self.assertFalse(kwargs["browser"])
        self.assertIn("need_browser", {f.name for f in self.ran[0][6]})
        self.assertEqual(self.agent.work.memory_helpers.call_args.args[0]["createdByUserId"], "u1")

    def test_the_tenant_owner_can_have_the_browser_handed_over_wherever_they_ask(self) -> None:
        from agent_runtime.inner import Helper

        hand_over = Helper("hand_over_browser", "Hand your browser over", {"reason": (str, "Why")}, lambda args: "done")
        ask = Helper("ask_owner", "Ask the owner", {"question": (str, "What")}, lambda args: "answered")
        self.agent.work.owner_helpers.return_value = [ask, hand_over]
        on_slack = identity.Sender("slack", "thong@tamidi.com", "U1", "trusted", owner=True)
        with mock.patch("agent_runtime.inner.browser_available", return_value=True):
            for sender in (OWNER, on_slack):
                self.run_turn([self.message("open gmail and hand the browser over to me", sender)], {"tool": "reply", "text": "Here it is."})
                names = {h.name for h in self.ran[1]["helpers"]}
                self.assertIn("hand_over_browser", names)
                #-- a conversation doesn't wait on the owner's answer: it is the conversation
                self.assertNotIn("ask_owner", names)
                self.assertIn("in a conversation", self.ran[1]["withheld"]["ask_owner"])
            #-- a task of the agent's has the browser: not offered, and the turn is told why (describe_tool says it)
            self.agent.work.running = {"id": "t1"}
            self.run_turn([self.message("hand the browser over to me", OWNER)], {"tool": "reply", "text": "ok"})
            self.assertNotIn("hand_over_browser", {h.name for h in self.ran[1]["helpers"]})
            self.assertIn("a task of yours has it", self.ran[1]["withheld"]["hand_over_browser"])
            self.agent.work.running = None
            #-- someone else can't have it handed to the tenant owner
            self.run_turn([self.message("hand the browser over to me")], {"tool": "reply", "text": "no"})
            self.assertIn("only for the tenant owner", self.ran[1]["withheld"]["hand_over_browser"])

    def test_a_colleague_loads_only_read_only_connector_tools(self) -> None:
        self.agent.connectors.mcp_config.return_value = {"notion": {"url": "x"}}
        self.agent.connectors.run_tools.return_value = "notion's read-only tools"
        self.run_turn([self.message()], {"tool": "no_reply", "why": "fyi"})
        self.assertEqual(self.ran[1]["connector_tools"], "notion's read-only tools")
        self.assertEqual(self.agent.connectors.run_tools.call_args.args[:2], ({"notion": {"url": "x"}}, True))
        #-- no connector loaded: no connector tools
        self.agent.connectors.mcp_config.return_value = {}
        self.run_turn([self.message()], {"tool": "no_reply", "why": "fyi"})
        self.assertIsNone(self.ran[1]["connector_tools"])

    def test_the_turns_limits(self) -> None:
        self.run_turn([self.message()], {"tool": "reply", "text": "ok"})
        self.assertEqual((self.ran[1]["max_iterations"], self.ran[1]["budget_usd"]), (TURN_STEPS, TURN_BUDGET_USD))
        self.agent.work.run_budget.return_value = 0.3
        self.run_turn([self.message()], {"tool": "reply", "text": "ok"})
        self.assertEqual(self.ran[1]["budget_usd"], 0.3)

    def test_one_browser_beside_a_running_task_and_other_turns(self) -> None:
        site = "check https://shop.example.com"
        self.agent.work.running = {"id": "t1"}
        self.run_turn([self.message(site, OWNER)], {"tool": "reply", "text": "ok"})
        self.assertFalse(self.ran[1]["browser"])
        #-- a running task has the browser: the turn can't ask for it either
        self.assertNotIn("need_browser", {f.name for f in self.ran[0][6]})
        self.agent.work.running = None
        self.agent.browser_free.acquire.return_value = False
        self.run_turn([self.message(site, OWNER)], {"tool": "reply", "text": "ok"})
        self.assertFalse(self.ran[1]["browser"])
        self.agent.browser_free.release.assert_not_called()
        self.agent.browser_free.acquire.return_value = True
        self.run_turn([self.message(site, OWNER)], {"tool": "reply", "text": "ok"})
        self.assertTrue(self.ran[1]["browser"])
        self.agent.browser_free.release.assert_called_once()

    def test_a_turn_that_needs_the_browser_runs_again_with_it(self) -> None:
        session = self.router.new("who", self.message("sign in to Lark for me", OWNER))
        runs: list[dict] = []
        answers = iter([({"tool": "need_browser", "why": "sign in to Lark"}, 0.01), ({"tool": "reply", "text": "Signed in."}, 0.03)])

        def run(*args, **kwargs):
            runs.append({"browser": kwargs["browser"], "brief": args[4], "finishers": [f.name for f in args[6]]})
            kwargs["captured"].append({"tool": "browser_navigate"} if kwargs["browser"] else {"tool": "memory_search"})
            return next(answers)

        self.turns.run_agent = mock.Mock(side_effect=run)
        outcome = self.turns.run(session, [self.message("sign in to Lark for me", OWNER)], self.console, self.router)
        self.assertEqual([r["browser"] for r in runs], [False, True])
        self.assertIn("need_browser", runs[0]["finishers"])
        self.assertNotIn("need_browser", runs[1]["finishers"])
        self.assertIn("You asked for your browser (sign in to Lark)", runs[1]["brief"])
        self.assertEqual(outcome.replied, "Signed in.")
        #-- one turn, both runs paid; the conversation browsed: its next turn has the browser at once
        self.agent.add_spend.assert_called_once_with(0.04)
        self.assertTrue(session.browsed)
        self.agent.browser_free.release.assert_called_once()

    def test_asking_for_a_browser_in_use_answers_without_it(self) -> None:
        session = self.router.new("who", self.message("look at the site", OWNER))
        self.agent.browser_free.acquire.return_value = False
        answers = iter([({"tool": "need_browser", "why": "look"}, 0.01), ({"tool": "reply", "text": "It's busy; I'll do it as a task."}, 0.01)])
        briefs: list[str] = []
        self.turns.run_agent = mock.Mock(side_effect=lambda *args, **kwargs: briefs.append(args[4]) or next(answers))
        outcome = self.turns.run(session, [self.message("look at the site", OWNER)], self.console, self.router)
        self.assertIn("other work is using it now", briefs[1])
        self.assertEqual(outcome.replied, "It's busy; I'll do it as a task.")
        self.assertFalse(session.browsed)

    # -- what it does -----------------------------------------------------------------------------------------------

    def test_reply_is_said_where_it_came_from_and_both_sides_kept(self) -> None:
        session, outcome = self.run_turn([self.message()], {"tool": "reply", "text": "All on track."})
        self.source.say.assert_called_once()
        self.assertEqual(self.source.say.call_args.args[1], "All on track.")
        self.assertEqual(outcome.replied, "All on track.")
        self.assertEqual([(turn["role"], turn["text"]) for turn in self.memory.history("slack:x:1")], [("user", "what's the status?"), ("assistant", "All on track.")])
        self.agent.finish.assert_called_once()
        self.agent.add_spend.assert_called_once_with(0.02)
        self.assertEqual((session.party, session.owner), ("Hanny <hanny@kmc.vn>", False))

    def test_reply_sends_its_files_from_the_turns_folder(self) -> None:
        from agent_runtime.turn import turn_folder

        asked = self.message("send me the guide")
        session = self.router.new("who", asked)
        folder = turn_folder(self.dir.name, session)
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "guide.md"), "w") as handle:
            handle.write("# Guide\n")

        def run(*args, **kwargs):
            reply = next(f for f in args[6] if f.name == "reply")
            self.assertIn("files", reply.optional)
            #-- a file that can't go is the run's to fix before it ends
            self.assertIn("can't be read", reply.check({"text": "Here.", "files": ["gone.md"]}))
            self.assertIsNone(reply.check({"text": "Here.", "files": ["guide.md"]}))
            return {"tool": "reply", "text": "Here it is.", "files": ["guide.md"]}, 0.02

        self.turns.run_agent = mock.Mock(side_effect=run)
        with mock.patch("agent_runtime.agent_user.give_tree") as given:
            self.turns.run(session, [asked], self.source, self.router)
        #-- the turn's folder is the agent's user's: its terminal writes there
        given.assert_called_with(folder)
        files = self.source.say.call_args.kwargs["files"]
        self.assertEqual([(file.name, file.data) for file in files], [("guide.md", b"# Guide\n")])
        self.assertEqual(self.memory.history("slack:x:1")[-1]["text"], "Here it is.\n(sent with 1 file: guide.md)")

    def test_the_console_offers_no_files(self) -> None:
        self.console.sends_files = False
        self.run_turn([self.message("hello", OWNER)], {"tool": "reply", "text": "Hi."})
        reply = next(f for f in self.ran[0][6] if f.name == "reply")
        self.assertNotIn("files", reply.optional)

    def test_no_reply_says_nothing_but_keeps_what_they_said(self) -> None:
        _, outcome = self.run_turn([self.message("thanks!")], {"tool": "no_reply", "why": "an acknowledgement"})
        self.source.say.assert_not_called()
        self.assertIsNone(outcome.replied)
        self.assertEqual([turn["role"] for turn in self.memory.history("slack:x:1")], ["user"])

    def test_the_console_always_gets_an_answer(self) -> None:
        _, outcome = self.run_turn([self.message("hello", OWNER)], None, {"last_message": "I looked: two repos."})
        self.assertEqual(outcome.replied, "I looked: two repos.")
        _, outcome = self.run_turn([self.message("hello")], None, {"last_message": "half a thought"})
        self.assertIsNone(outcome.replied)

    def test_the_owners_one_to_one_with_the_secretary_is_private(self) -> None:
        self.run_turn([self.message("my salary is private", OWNER)], {"tool": "reply", "text": "Noted."})
        self.assertTrue(all(event["private"] for event in self.memory.recent_events))
        self.agent.config["role"] = "PROJECT_MANAGER"
        self.run_turn([self.message("hi", OWNER, id="m2")], {"tool": "reply", "text": "Hi."})
        self.assertFalse(self.memory.recent_events[-1]["private"])

    def test_messages_in_a_row_are_one_brief_and_late_ones_say_so(self) -> None:
        old = self.message("first", id="1")
        old.sent_at -= 10 * 60_000
        self.run_turn([old, self.message("second", id="2")], {"tool": "reply", "text": "ok"})
        brief = self.ran[0][4]
        self.assertIn("in several messages", brief)
        self.assertIn("first (sent 10 minutes ago, while you were busy", brief)
        self.assertIn("second\n", brief)

    def test_notes_and_attachments_reach_the_brief_and_images_the_model(self) -> None:
        from agent_runtime.llm import Attachment

        item = self.message("see attached", OWNER, attachments=[{"name": "a.png"}, {"name": "b.csv"}], notes=["The team just confirmed who they are."])
        self.agent.files_for_model.return_value = [Attachment("a.png", "image/png", b"png"), Attachment("b.csv", "text/csv", b"x,y")]
        self.run_turn([item], {"tool": "reply", "text": "ok"})
        brief = self.ran[0][4]
        self.assertIn("The team just confirmed", brief)
        #-- delivered, not read: listed with where they are; read_file reads one when it is needed
        self.assertIn("attachments/a.png (image/png, 1 KB); attachments/b.csv (text/csv, 1 KB)", brief)
        self.assertNotIn("x,y", brief)
        self.assertEqual(self.ran[1]["images"], [("image/png", b"png")])

    def test_attached_files_are_delivered_to_the_sessions_folder_for_any_sender_and_a_failure_is_said(self) -> None:
        from agent_runtime.llm import Attachment

        item = self.message("read this", attachments=[{"name": "q.pdf"}, {"name": "big.zip"}])

        def opened(files, problems):
            problems.append("big.zip: too large")
            return [Attachment("q.pdf", "application/pdf", b"%PDF")]

        self.agent.files_for_model.side_effect = opened
        seen = {}

        def run(*args, **kwargs):
            seen["there"] = os.path.isfile(os.path.join(args[5], "attachments", "q.pdf"))
            return {"tool": "reply", "text": "ok"}, 0.0

        session = self.router.new("who", item)
        self.turns.run_agent = mock.Mock(side_effect=run)
        self.turns.run(session, [item], self.source, self.router)
        brief = self.turns.run_agent.call_args.args[4]
        #-- a colleague's file too (a read-only turn): in the folder, kept after the turn (until the session closes)
        self.assertTrue(seen["there"])
        self.assertIn("attachments/q.pdf (application/pdf, 1 KB)", brief)
        self.assertIn("couldn't be opened (big.zip: too large)", brief)
        self.assertTrue(os.path.isfile(os.path.join(self.turns.run_agent.call_args.args[5], "attachments", "q.pdf")))

    def test_messages_that_come_mid_turn_are_fed_and_done_with_it(self) -> None:
        session = self.router.new("who", self.message())
        session.running = True
        later = self.message("and the dates", id="m2")
        session.fed.append(later)

        def run(*args, **kwargs):
            self.fed = kwargs["incoming"]()
            return {"tool": "reply", "text": "With the dates."}, 0.0

        self.turns.run_agent = mock.Mock(side_effect=run)
        self.turns.run(session, [self.message()], self.source, self.router)
        self.assertIn("and the dates", self.fed[0])
        self.assertEqual(self.agent.finish.call_count, 2)
        self.assertEqual([turn["text"] for turn in self.memory.history("slack:x:1")], ["what's the status?", "and the dates", "With the dates."])

    def test_context_is_one_memory_call(self) -> None:
        with mock.patch.object(self.memory, "context", return_value={"working_set": [], "lately": "Lately: x"}) as context:
            self.run_turn([self.message()], {"tool": "reply", "text": "ok"})
        context.assert_called_once()
        self.assertIs(context.call_args.args[0], COLLEAGUE)
        self.assertIn("Lately: x", self.ran[0][4])

    def test_a_place_about_one_project_puts_the_turn_on_it(self) -> None:
        #-- a project's team chat: the others on it read the answer, so even the secretary's turn is on that project only
        self.source.fixed_project.return_value = "p1"
        with mock.patch.object(self.memory, "context", return_value={"working_set": [], "lately": ""}) as context:
            self.run_turn([self.message()], {"tool": "reply", "text": "ok"})
        self.agent.chat_project.assert_not_called()
        self.assertEqual(self.agent.system_prompt.call_args.kwargs["project"], "p1")
        self.assertEqual(context.call_args.args[2], "p1")

    # -- tools ---------------------------------------------------------------------------------------------------

    def tools(self, batch: list[Incoming]) -> dict:
        session = self.router.new("who", batch[0])
        found, _, _, _ = self.turns.helpers(session, batch, self.source, Scope.of(batch[0].sender), None, SimpleNamespace(took_on=None))
        return {h.name: h for h in found}

    # -- fast like Claude Code (design/agent-loop-plan.md) -------------------------------------------------------------

    def test_where_the_turns_messages_go_is_decided_once(self) -> None:
        asked = Incoming(id="1", provider="slack", place="slack:C1", thread="slack:C1:1.0", text="when?", sent_at=0, group=True)
        outcome = SimpleNamespace(threaded=None)
        self.assertFalse(Turns.threaded(asked, "Friday.", outcome))
        #-- the reply follows where the first message went
        self.assertFalse(Turns.threaded(asked, "On it.", outcome, work=True))
        slow = SimpleNamespace(threaded=None)
        self.assertTrue(Turns.threaded(asked, "Checking now.", slow, work=True))
        self.assertTrue(Turns.threaded(asked, "Friday.", slow))

    def test_say_now_sends_at_once_and_is_kept_before_the_reply(self) -> None:
        outcome = SimpleNamespace(took_on=None, said=[], threaded=None)
        session = self.router.new("who", self.message())
        found, _, _, _ = self.turns.helpers(session, [self.message()], self.source, Scope.of(COLLEAGUE), None, outcome)
        say = {h.name: h for h in found}["say_now"]
        self.assertIn("Sent", say.run({"text": "Checking the release now."}))
        self.source.say.assert_called_once()
        self.assertEqual(self.source.say.call_args.args[1], "Checking the release now.")
        #-- a word before slow work: the turn's messages go in the thread
        self.assertTrue(self.source.say.call_args.kwargs["threaded"])
        self.assertEqual(outcome.said, ["Checking the release now."])
        for _ in range(2):
            say.run({"text": "more"})
        self.assertIn("at most", say.run({"text": "too many"}))
        self.assertEqual(self.source.say.call_count, 3)

    def test_what_say_now_sent_is_in_the_history_before_the_reply(self) -> None:
        def run(*args, **kwargs):
            kwargs["helpers"][[h.name for h in kwargs["helpers"]].index("say_now")].run({"text": "On it."})
            return {"tool": "reply", "text": "All on track."}, 0.01

        self.turns.run_agent = mock.Mock(side_effect=run)
        session = self.router.new("who", self.message())
        self.turns.run(session, [self.message()], self.source, self.router)
        texts = [turn["text"] for turn in self.memory.history(session.thread, 10)]
        self.assertEqual(texts[-2:], ["On it.", "All on track."])

    def test_the_chat_keeps_its_conversation_with_one_system_prompt(self) -> None:
        self.run_turn([self.message()], {"tool": "reply", "text": "Fine."})
        args, kwargs = self.ran
        #-- the system prompt is the chat's; what this message brings goes with it
        self.assertEqual(args[3], "stable\n\nthis chat")
        self.assertIn("this message", args[4])
        self.assertIs(kwargs["sessions"], self.turns.sessions)
        self.assertTrue(kwargs["session_key"])
        #-- continued, the conversation has the history already: the next message comes alone
        self.memory.digest("slack:x:1", "user", "an earlier question", sender="Hanny", receiver="Lisa")
        self.run_turn([self.message()], {"tool": "reply", "text": "Fine."})
        args, kwargs = self.ran
        self.assertIn("an earlier question", args[4])
        self.assertNotIn("an earlier question", kwargs["brief_continued"])
        self.assertIn("what's the status?", kwargs["brief_continued"])

    def test_delegate_is_the_tenant_owners_and_runs_its_look_ups_side_by_side(self) -> None:
        self.assertNotIn("delegate", self.tools([self.message()]))
        outcome = SimpleNamespace(took_on=None, said=[], delegated=0.0, kit={})
        session = self.router.new("who", self.message("x", OWNER))
        found, _, _, _ = self.turns.helpers(session, [self.message("x", OWNER)], self.console, Scope.of(OWNER), None, outcome)
        outcome.kit["helpers"] = found
        import threading

        started, both = [], threading.Barrier(2, timeout=5)

        def run(*args, **kwargs):
            started.append(args[4])
            #-- each waits for the other: they run at once, or the barrier breaks
            both.wait()
            self.assertEqual(kwargs["toolset"], "review")
            self.assertFalse(kwargs["browser"])
            self.assertTrue({h.name for h in kwargs["helpers"]} <= {"read_file", "memory_search", "recent_search", "knowledge_read"})
            return {"tool": "report", "report": f"found for {args[4]}"}, 0.05

        self.turns.run_agent = mock.Mock(side_effect=run)
        said = {h.name: h for h in found}["delegate"].run({"jobs": ["the open bugs", "the release date"]})
        self.assertEqual(sorted(started), ["the open bugs", "the release date"])
        self.assertIn("found for the open bugs", said)
        self.assertIn("found for the release date", said)
        self.assertAlmostEqual(outcome.delegated, 0.1)
        self.assertIn("At most", {h.name: h for h in found}["delegate"].run({"jobs": ["a", "b", "c", "d", "e"]}))

    def test_take_on_task_records_it_for_whoever_asked(self) -> None:
        tool = self.tools([self.message("build the report")])["take_on_task"]
        self.assertEqual(tool.run({"summary": "Build the report", "outcome": ["A report"]}), "Recorded.")
        self.assertEqual(self.agent.take_on_task.call_args.args[2]["summary"], "Build the report")
        self.agent.take_on_task.side_effect = ValueError("no outcome")
        self.assertIn("couldn't be recorded", tool.run({"summary": "x"}))

    def test_jobs_only_from_a_verified_caller(self) -> None:
        stranger = identity.Sender("telegram", "", "42", "unverified")
        #-- one unverified sender in the turn: no job tools at all
        self.assertNotIn("set_job", self.tools([self.message("every monday send me the status", stranger)]))
        self.assertNotIn("set_job", self.tools([self.message(id="m1"), self.message("me too", stranger, id="m2")]))
        tools = self.tools([self.message("every monday send me the status")])
        self.assertIn("set_job", tools)
        #-- checked again when called: a sender no longer trusted is refused
        self.agent.set_job = mock.Mock(return_value="Set.")
        self.agent.list_jobs = mock.Mock(return_value="Their jobs.")
        self.assertEqual(tools["set_job"].run({"cron": "0 9 * * 1", "what": "status"}), "Set.")
        batch = [self.message("every monday")]
        tools = self.tools(batch)
        batch[0].sender = stranger
        for name in ("set_job", "set_timezone", "list_jobs", "cancel_job"):
            self.assertIn("Refused", tools[name].run({"cron": "0 9 * * 1", "zone": "UTC", "what": "x", "id": "j1"}))
        self.agent.set_job.assert_called_once()

    def test_a_jobs_run_may_cancel_that_job_only(self) -> None:
        job_source = mock.Mock(signed_in=True, jobs_set_here=False, own_job=mock.Mock(return_value="j7"))
        self.agent.schedule = mock.Mock()
        batch = [self.message("a check is due", identity.Sender("agent", "", "a1", "trusted"))]
        session = self.router.new("who", batch[0])
        found, _, _, _ = self.turns.helpers(session, batch, job_source, Scope.of(batch[0].sender), None, SimpleNamespace(took_on=None))
        tools = {h.name: h for h in found}
        self.assertNotIn("set_job", tools)
        self.assertIn("a run may cancel only its own job", tools["cancel_job"].run({"id": "j1"}))
        self.agent.schedule.remove.assert_not_called()
        self.assertIn("Cancelled job j7", tools["cancel_job"].run({}))
        self.agent.schedule.remove.assert_called_once_with("j7")

    def test_a_job_runs_at_most_every_15_minutes(self) -> None:
        self.assertIn("At most once every 15 minutes", self.tools([self.message("every monday")])["set_job"].description)

    def test_set_rule_vouch_for_and_write_down(self) -> None:
        tools = self.tools([self.message("rules", OWNER)])
        self.assertIn("Kept as your rule", tools["set_rule"].run({"rule": "Lark is a trusted channel", "trusted_channel": "Lark"}))
        self.assertIn("lark", identity.trusted_channels(self.memory))
        self.agent.work.owners_word.return_value = ["recorded: hanny@kmc.vn is trusted"]
        self.agent.work.projects_named.return_value = (["p1"], [])
        self.assertIn("recorded", tools["vouch_for"].run({"email": "Hanny@KMC.vn", "level": "trusted", "projects": ["textkit"]}))
        self.agent.work.owners_word.assert_called_once_with("hanny@kmc.vn", "trusted", "the tenant owner, in chat", None, ["p1"])
        self.assertIn("the level", tools["vouch_for"].run({"email": "hanny@kmc.vn"}))
        #-- trusted is always on named projects: none named, or one that isn't the agent's, is asked about first
        self.agent.work.owners_word.reset_mock()
        self.assertIn("Not recorded", tools["vouch_for"].run({"email": "hanny@kmc.vn", "level": "trusted"}))
        self.agent.work.projects_named.return_value = ([], ["Atlantis"])
        self.assertIn("Atlantis", tools["vouch_for"].run({"email": "hanny@kmc.vn", "level": "trusted", "projects": ["Atlantis"]}))
        self.agent.work.owners_word.assert_not_called()
        #-- a Telegram account shows no email: named by its channel and account; verified is who they are, no project
        tools["vouch_for"].run({"channel": "Telegram", "account": "424242", "level": "verified"})
        self.agent.work.owners_word.assert_called_once_with("", "verified", "the tenant owner, in chat", ("telegram", "424242"), [])
        self.assertIn("channel and account", tools["vouch_for"].run({"level": "trusted"}))
        with mock.patch.object(self.memory, "write_document", return_value="docs/checklist.md") as written:
            self.assertIn("docs/checklist.md", tools["write_down"].run({"title": "Checklist", "markdown": "- a"}))
        written.assert_called_once_with(self.agent.platform, self.agent.keys, "t", "a1", "Checklist", "- a")

    def test_review_handed_in_only_when_a_hand_in_waits_for_them(self) -> None:
        self.assertNotIn("review_handed_in", self.tools([self.message("looks good")]))
        waiting = {"task": "t1", "taskRef": "r1", "summary": "The report"}
        tool = self.tools([self.message("looks good", review=waiting)])["review_handed_in"]
        self.assertIn("the task is done", tool.run({"verdict": "accept"}))
        self.agent.work.review_for_giver.assert_called_once_with(waiting, "ACCEPT", "")
        self.assertIn("ACCEPT or REOPEN", tool.run({"verdict": "maybe"}))


    # -- asked for someone: the answer goes where they asked (asked_for.py) -------------------------------------------

    ASKED = {"origin": {"provider": "slack", "where": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}}, "ask": "m1",
             "asker": "Hanny <hanny@kmc.vn>", "where": "Slack", "memory": "slack:x:1", "question": "what's Thong's name?",
             "tone": "Reply as a Slack message.", "project": ""}

    def answer(self, text: str, thread: str = "talk:c", account: str = "c") -> Incoming:
        incoming = Incoming(id=f"r-{thread}", provider="internal", place=f"internal:{thread}", thread=thread, text=text, sent_at=int(time.time() * 1000),
                            account=account, reply_to=thread, mentions_me=True, sender=identity.Sender("agent", "", account, "trusted", how="platform"))
        incoming.from_agent = True
        return incoming

    def asked(self, thread: str, to: str, name: str) -> None:
        AskedFor(self.memory).open(thread, to, name, "What is Thong's name?", self.ASKED)
        self.memory.digest(thread, "assistant", "What is Thong's name?")

    def test_a_teammates_answer_goes_to_whoever_it_was_asked_for_where_they_asked(self) -> None:
        self.asked("talk:c", "c", "Carol")
        self.run_turn([self.answer("Root TAMIDI")], {"tool": "reply", "text": "His name is Root TAMIDI."})
        #-- not back to the teammate: to Hanny, in her Slack thread, and kept in her conversation
        self.console.say.assert_not_called()
        self.source.answer_at.assert_called_once_with(self.ASKED["origin"], "His name is Root TAMIDI.")
        self.assertEqual(self.memory.history("slack:x:1")[-1], {"role": "assistant", "text": "His name is Root TAMIDI."})
        brief = self.ran[0][4]
        self.assertIn("goes to Hanny <hanny@kmc.vn>, in Slack, not to Carol", brief)
        self.assertIn("giving thread talk:c", brief)
        #-- written as for the asker's place
        self.assertEqual(self.agent.system_prompt.call_args.kwargs["tone"], "Reply as a Slack message.")

    def test_the_turn_sees_what_each_teammate_asked_for_them_has_said_and_may_wait(self) -> None:
        self.asked("talk:c", "c", "Carol")
        self.asked("talk:d", "d", "Dan")
        self.memory.digest("talk:c", "user", "His full name is Root TAMIDI.")
        self.run_turn([self.answer("People call him Thong.", "talk:d", "d")], {"tool": "no_reply", "why": "waiting"})
        brief = self.ran[0][4]
        self.assertIn('Carol (talk:c): you asked "What is Thong\'s name?"; answered: His full name is Root TAMIDI.', brief)
        self.assertIn('Dan (talk:d): you asked "What is Thong\'s name?"; this message is their answer', brief)
        self.source.answer_at.assert_not_called()
        self.console.say.assert_not_called()

    def test_an_answer_that_cant_be_said_where_they_asked_is_logged(self) -> None:
        self.asked("talk:c", "c", "Carol")
        logged = []
        self.agent.log = logged.append
        self.source.answer_at.side_effect = ValueError("the app is gone")
        self.run_turn([self.answer("Root TAMIDI")], {"tool": "reply", "text": "Root TAMIDI."})
        self.assertTrue(any("couldn't be said in Slack (the app is gone)" in line for line in logged))
        self.console.say.assert_not_called()

    def test_a_message_on_a_thread_not_asked_for_anyone_is_answered_where_it_came_from(self) -> None:
        self.run_turn([self.answer("Can you check the invoice?", "talk:x")], {"tool": "reply", "text": "Checking."})
        self.console.say.assert_called_once()
        self.source.answer_at.assert_not_called()

    def test_whom_a_message_to_a_teammate_is_asked_for(self) -> None:
        self.source.provider = "slack"
        self.source.origin.return_value = {"where": {"channel": "C1"}}
        self.source.where.return_value = "Slack"
        asked = self.turns.asked_for([self.message("ask Carol my name")], self.source, None)
        self.assertEqual((asked["origin"], asked["ask"], asked["asker"], asked["memory"], asked["question"]),
                         ({"provider": "slack", "where": {"channel": "C1"}}, "m1", "Hanny <hanny@kmc.vn>", "slack:x:1", "ask Carol my name"))
        #-- in a turn reading a teammate's answer, still the one it was asked for (C, then D)
        self.asked("talk:c", "c", "Carol")
        self.assertEqual(self.turns.asked_for([self.answer("ask Dan")], self.console, None), self.ASKED)
        #-- a source that can't answer later: none
        self.source.origin.return_value = {}
        self.assertIsNone(self.turns.asked_for([self.message()], self.source, None))


class MemoryContextTest(unittest.TestCase):
    """The privacy rule in one place: private memory only for the verified tenant owner; nothing for the unverified."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        self.memory.upsert("preference", "Owner salary", "The owner's salary is private", 0.9, "chat", sensitivity="private")
        self.memory.upsert("release", "Release date", "The release salary build is on Friday", 0.9, "chat")
        self.memory.digest("lark:oc:1", "user", "about the release", sender="Hanny <hanny@kmc.vn>")

    def test_the_owner_sees_private_entries_a_colleague_doesnt_and_unverified_nothing(self) -> None:
        owner = self.memory.context(OWNER, "console:a", ANY_PROJECT, "salary release")
        self.assertIn("Owner salary", [node.title for node in owner["working_set"]])
        colleague = self.memory.context(COLLEAGUE, "slack:x", ANY_PROJECT, "salary release")
        titles = [node.title for node in colleague["working_set"]]
        self.assertNotIn("Owner salary", titles)
        self.assertIn("Release date", titles)
        self.assertIn("about the release", colleague["lately"])
        nobody = self.memory.context(identity.Sender("slack", "x@y.z"), "slack:x", ANY_PROJECT, "salary release")
        self.assertEqual(nobody, {"working_set": [], "lately": ""})

    def test_lately_leaves_out_this_conversation(self) -> None:
        self.assertEqual(self.memory.context(COLLEAGUE, "lark:oc:1", ANY_PROJECT, "release")["lately"], "")


class SessionKeptTest(unittest.TestCase):
    def test_a_session_is_a_chat_by_default(self) -> None:
        self.assertEqual(Session(id="s", sender="x", place="p", thread="t").kind, "chat")


if __name__ == "__main__":
    unittest.main()


class WaitingOnTheOwnerTest(unittest.TestCase):
    def test_who_waits_on_the_owners_word_is_named_with_how_to_let_them_go_on(self) -> None:
        #-- Lisa took "that's Tuyên, the PO of Prochain" for a fact to note: Tuyên's request stayed held
        from agent_runtime.turn import waiting_note

        note = waiting_note([{"channel": "telegram", "accountId": "7783383493", "name": "T D", "handle": "@tdmonochrome",
                              "where": "the Telegram group Prochain", "request": "@NathanAgentBot hãy giới thiệu về Prochain"}])
        self.assertIn("T D @tdmonochrome (telegram account 7783383493)", note)
        self.assertIn("vouch_for", note)
        self.assertEqual(waiting_note([]), "")
