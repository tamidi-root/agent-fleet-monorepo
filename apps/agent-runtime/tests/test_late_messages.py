import os
import tempfile
import time
import unittest
from unittest import mock

from agent_runtime import main
from agent_runtime.llm import Provider
from agent_runtime.memory import Memory


class LateMessageTest(unittest.TestCase):
    """A chat message that waited while the agent ran a task, and the chat went on after it (the owner asked again, the
    run's question was answered, the work was reported): it gets no second answer unless something in it is still open."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.agent = main.Agent.__new__(main.Agent)
        self.agent.memory = self.memory
        self.agent.config = {"tenantId": "t", "agentId": "a", "role": "SECRETARY"}
        self.agent.knowledge = mock.Mock(projects=[])
        self.agent.spend_usd = 0.0
        self.agent.keys = mock.Mock()
        self.agent.keys.open_json.return_value = {"text": "open a new browser session and log in to your webmail"}
        self.agent.platform = mock.Mock()
        self.agent.work = mock.Mock(chat_seen_at=0, answered=set())
        self.agent.work.owner_replies.return_value = []
        self.agent.worker, self.agent.pruned_at = None, time.time()
        self.agent.provider = mock.Mock(return_value=Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"]))

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def message(self, minutes_ago: float) -> dict:
        return {"id": "m1", "threadKey": "console:a", "dedupeKey": "d", "envelope": {}, "createdAt": int((time.time() - minutes_ago * 60) * 1000)}

    def test_said_since_is_what_came_after_a_moment(self) -> None:
        self.memory.digest("console:a", "user", "before")
        moment = int(time.time() * 1000)
        time.sleep(0.01)
        self.memory.digest("console:a", "assistant", "after")
        self.memory.digest("other", "user", "elsewhere")
        self.assertEqual(self.memory.said_since("console:a", moment), [{"role": "assistant", "text": "after"}])

    def test_handled_since_gets_no_reply(self) -> None:
        sent = self.message(21)
        self.memory.digest("console:a", "assistant", "Inbox has 3 emails; I used imaplib.")
        with mock.patch.object(main, "complete_json", return_value=({"open": False}, 0.001)), mock.patch.object(main, "complete") as reply:
            self.assertIsNone(self.agent.chat(sent))
        reply.assert_not_called()
        self.agent.platform.call.assert_not_called()
        self.assertEqual(self.memory.history("console:a")[-1], {"role": "user", "text": "open a new browser session and log in to your webmail"})

    def test_still_open_is_answered_knowing_it_is_late(self) -> None:
        sent = self.message(21)
        self.memory.digest("console:a", "assistant", "Something else entirely.")
        decisions = iter([({"open": True}, 0.0), ({"action": "reply", "confidence": 0.9}, 0.0)])
        with mock.patch.object(main, "complete_json", side_effect=lambda *a, **k: next(decisions)), \
                mock.patch.object(main, "complete", return_value=mock.Mock(text="On it.", cost_usd=0.0, model="m")) as reply, \
                mock.patch.object(self.agent, "system_prompt", side_effect=lambda known, note, sender=None, project=None: note) as system:
            self.agent.memory.working_set = mock.Mock(return_value=[])
            self.agent.files_for_model = mock.Mock(return_value=[])
            self.assertIsNotNone(self.agent.chat(sent))
        self.assertIn("waited 21 minutes", system.call_args.args[1])
        reply.assert_called_once()

    def test_a_fresh_message_skips_the_check(self) -> None:
        with mock.patch.object(main, "QUIET_S", 0), mock.patch.object(main, "complete_json", return_value=({"action": "reply", "confidence": 0.9}, 0.0)) as decided, \
                mock.patch.object(main, "complete", return_value=mock.Mock(text="Hi.", cost_usd=0.0, model="m")), \
                mock.patch.object(self.agent, "system_prompt", return_value=""):
            self.agent.memory.working_set = mock.Mock(return_value=[])
            self.agent.files_for_model = mock.Mock(return_value=[])
            self.agent.chat(self.message(0))
        self.assertEqual(decided.call_count, 1)


class GatherTest(unittest.TestCase):
    """The owner writes in two messages, seconds apart: one reply, for both."""

    def test_follow_ups_until_a_quiet_moment_are_one_request(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.config = {"tenantId": "t", "agentId": "a"}
        now = int(time.time() * 1000)
        first = {"id": "m1", "threadKey": "console:a", "createdAt": now}
        follow = {"id": "m2", "threadKey": "console:a", "dedupeKey": "d2", "envelope": {}, "createdAt": now + 3000}
        agent.work = mock.Mock(answered=set())
        agent.work.owner_replies.return_value = [{**first, "dedupeKey": "d1", "envelope": {}}, follow]
        agent.keys = mock.Mock()
        agent.keys.open_json.return_value = {"text": "and open a new browser session for it", "files": [{"name": "a.png"}]}
        with mock.patch.object(main, "QUIET_S", 0), mock.patch.object(main.time, "sleep"):
            text, files, last = agent.gather(first, "check your inbox", [])
        self.assertEqual(text, "check your inbox\n\nand open a new browser session for it")
        self.assertEqual(files, [{"name": "a.png"}])
        self.assertEqual(last, now + 3000)
        #-- the follow-up gets no reply of its own
        self.assertEqual(agent.work.answered, {"m2"})

    def test_a_message_that_waited_is_not_held_for_more(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.work = mock.Mock()
        old = {"id": "m1", "threadKey": "console:a", "createdAt": int(time.time() * 1000) - 10 * 60_000}
        self.assertEqual(agent.gather(old, "hi", []), ("hi", [], old["createdAt"]))
        agent.work.owner_replies.assert_not_called()


class LeaseTest(unittest.TestCase):
    def test_an_item_that_waited_past_its_lease_is_left_to_come_back(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        for name in ("sync", "report", "tend_memory", "handle_chat"):
            setattr(agent, name, mock.Mock())
        agent.chat_told = None
        agent.config = {"agentId": "a"}
        agent.work = mock.Mock(answered=set())
        #-- no task running; the chats' workspaces were just pruned (that check reads the clock first)
        agent.worker, agent.pruned_at = None, 1000.0
        clock = iter([1000.0, 1000.0, 1000.0, 1000.0 + main.LEASE_SECONDS])
        items = [{"kind": "REVIEW", "id": "first", "leaseToken": "l1"}, {"kind": "REVIEW", "id": "late", "leaseToken": "l2"}]
        agent.platform = mock.Mock()
        agent.platform.call.side_effect = lambda method, path, *args, **kwargs: {"items": items} if path.endswith("/receive") else {}
        with mock.patch.object(main.time, "time", side_effect=lambda: next(clock)):
            agent.step()
        self.assertEqual([call.args[0]["id"] for call in agent.work.handle_review.call_args_list], ["first"])


if __name__ == "__main__":
    unittest.main()
