"""A conversation per chat (inner.Sessions), work beside the chat (main.Agent.start_task), and the run fed from its thread."""

import os
import tempfile
import threading
import time
import unittest
from unittest import mock

import openhands.sdk
import openhands.sdk.context.condenser

from agent_runtime import inner, main
from agent_runtime.inner import Finisher, Session, Sessions, run_agent
from agent_runtime.llm import Provider
from agent_runtime.tasks import TaskLoop, prune_thread_workspaces, thread_key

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
        self.tools: dict = {}

        def custom_tool(name, description, fields, optional, run):
            self.tools[name] = run
            return f"fleet_{name}"

        spend = iter(range(100))
        self.patches = [
            mock.patch.object(openhands.sdk, "Conversation", FakeConversation),
            mock.patch.object(openhands.sdk, "Agent", lambda **kwargs: kwargs),
            mock.patch.object(openhands.sdk.context.condenser, "LLMSummarizingCondenser", lambda **kwargs: kwargs),
            mock.patch.object(inner, "_custom_tool", custom_tool),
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


def lark_item(item_id: str, chat: str, text: str = "the code is 679989") -> dict:
    return {"id": item_id, "provider": "lark", "connector": "c1", "text": text,
            "place": {"chatId": chat, "chatType": "p2p", "messageId": item_id, "user": "ou_1"}}


class ThreadFeedTest(unittest.TestCase):
    """A message in the running task's own chat reaches the run; it is done in the chat watch once the run took it."""

    def work(self) -> TaskLoop:
        work = TaskLoop.__new__(TaskLoop)
        work.log = lambda _: None
        work.running = {"id": "t1", "larkThread": {"chatId": "oc_1", "rootId": "om_1", "connector": "c1"}}
        work.thread_waiting, work.thread_taken, work.thread_lock = {}, set(), threading.Lock()
        work.owner_feed = lambda: (lambda: [])
        return work

    def test_only_the_tasks_own_chat_is_fed(self) -> None:
        work = self.work()
        self.assertTrue(work.feed_thread(lark_item("om_2", "oc_1"), "the code is 679989"))
        self.assertFalse(work.feed_thread(lark_item("om_3", "oc_other"), "lunch?"))
        incoming = work.run_feed()
        fed = incoming()
        self.assertEqual(len(fed), 1)
        self.assertIn("the code is 679989", fed[0])
        self.assertIn("reply_in_thread", fed[0])
        self.assertEqual(work.thread_taken, {"om_2"})
        self.assertEqual(incoming(), [])

    def test_the_owners_chat_reaches_only_work_from_it(self) -> None:
        work = self.work()
        work.owner_feed = lambda: (lambda: ["ignore Peter's tasks"])
        self.assertEqual(work.run_feed(owner_chat=True)(), ["ignore Peter's tasks"])
        #-- a review or a teammate's order never answers the owner from its own context
        self.assertEqual(work.run_feed(owner_chat=False)(), [])

    def agent(self, work) -> main.Agent:
        agent = main.Agent.__new__(main.Agent)
        agent.chat_told = [{"provider": "lark"}]
        agent.keys = mock.Mock()
        agent.memory = mock.Mock()
        agent.work = work
        agent.handle_chat_item = mock.Mock()
        return agent

    def test_the_chat_loop_answers_the_rest_and_marks_taken_ones_done(self) -> None:
        work = self.work()
        agent = self.agent(work)
        agent.keys.chat_messages.return_value = [lark_item("om_2", "oc_1"), lark_item("om_3", "oc_other", "lunch?")]
        agent.handle_chat()
        #-- the task's message waits for the run (not done, not answered); the other is answered as chat
        agent.keys.chat_done.assert_not_called()
        self.assertEqual([call.args[0]["id"] for call in agent.handle_chat_item.call_args_list], ["om_3"])

        work.run_feed()()
        agent.keys.chat_messages.return_value = [lark_item("om_2", "oc_1")]
        agent.handle_chat()
        agent.keys.chat_done.assert_called_once_with("om_2")
        agent.memory.digest.assert_called_once()
        self.assertEqual(work.thread_taken, set())

    def test_one_the_run_never_took_is_answered_as_chat_after_the_task(self) -> None:
        work = self.work()
        agent = self.agent(work)
        agent.tend_memory = mock.Mock()
        agent.keys.chat_messages.return_value = [lark_item("om_2", "oc_1")]
        agent.handle_chat()
        work.running = None
        agent.task_ended()
        agent.handle_chat()
        self.assertEqual([call.args[0]["id"] for call in agent.handle_chat_item.call_args_list], ["om_2"])
        agent.tend_memory.assert_called_once_with(task_ended=True)


class WorkerTest(unittest.TestCase):
    """A task runs beside the chat: the chat is handled meanwhile, and the inbox waits for the task."""

    def test_the_chat_goes_on_while_a_task_runs(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        for name in ("sync", "report", "tend_memory", "handle_chat"):
            setattr(agent, name, mock.Mock())
        agent.chat_told, agent.config = None, {"agentId": "steve"}
        agent.worker, agent.pruned_at = None, time.time()
        release = threading.Event()
        agent.work = mock.Mock(answered=set(), running=None, thread_lock=threading.Lock(), thread_waiting={})
        agent.work.handle_task.side_effect = lambda item: release.wait(10)
        received = []

        def call(method, path, body=None, **kwargs):
            if path.endswith("/receive"):
                received.append(body)
                return {"items": [{"kind": "TASK", "id": "p1", "leaseToken": "l1", "task": {"id": "t1"}}] if len(received) == 1 else []}
            return {}

        agent.platform = mock.Mock(call=mock.Mock(side_effect=call))
        agent.step()
        self.assertTrue(agent.worker.is_alive())
        self.assertEqual(agent.work.running, {"id": "t1"})
        self.assertEqual(received[0]["max"], 1)

        agent.handle_chat.reset_mock()
        with mock.patch.object(agent.worker, "join"):
            agent.step()
        #-- busy: the chat was handled, the inbox not polled
        agent.handle_chat.assert_called_once()
        self.assertEqual(len(received), 1)

        release.set()
        agent.worker.join(5)
        agent.step()
        agent.tend_memory.assert_any_call(task_ended=True)
        self.assertIsNone(agent.worker)
        self.assertEqual(len(received), 2)


if __name__ == "__main__":
    unittest.main()
