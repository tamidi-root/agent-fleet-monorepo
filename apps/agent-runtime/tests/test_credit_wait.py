"""Every AI provider out of credit: a message or a task waits for credit (never given up for it), and the person who
wrote hears once, in plain words, where they wrote."""

import os
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, main
from agent_runtime.main import Agent
from agent_runtime.memory import Memory
from agent_runtime.sources import Incoming
from agent_runtime.tasks import TaskLoop


def incoming(thread: str = "tg:1", owner: bool = True, **fields) -> Incoming:
    sender = identity.Sender("telegram", "", "1", "trusted" if owner else "unverified", owner=owner)
    return Incoming(id=f"m-{thread}-{len(fields)}", provider="telegram", place=thread, thread=thread, text="hi", sent_at=0, account="1", sender=sender, **fields)


def agent() -> Agent:
    found = Agent.__new__(Agent)
    found.flow_lock = threading.Lock()
    found.under_way = set()
    found.credit_said = set()
    return found


class MessageWaitsForCreditTest(unittest.TestCase):
    def test_put_back_uncounted_and_the_owner_hears_once_per_conversation(self) -> None:
        source = mock.Mock()
        found = agent()
        found.credit_wait(incoming(), source)
        found.credit_wait(incoming(), source)
        self.assertEqual(source.later.call_count, 2)
        self.assertEqual(source.later.call_args.args[1], main.PROVIDER_ASIDE_S)
        source.failed.assert_not_called()
        source.say.assert_called_once()
        self.assertEqual(source.say.call_args.args[1], main.CREDIT_OUT_OWNER_REPLY)

    def test_someone_else_hears_nothing_of_credit_and_agents_hear_nothing(self) -> None:
        source = mock.Mock()
        found = agent()
        found.credit_wait(incoming("slack:C1", owner=False), source)
        self.assertEqual(source.say.call_args.args[1], main.CREDIT_OUT_REPLY)
        found.credit_wait(incoming("internal:x", from_agent=True), source)
        self.assertEqual(source.say.call_count, 1)


class SpendReportTest(unittest.TestCase):
    def test_what_was_reported_still_counts_until_the_next_config(self) -> None:
        found = Agent.__new__(Agent)
        found.config = {"budgetCents": 10_000, "spendCents": 9_000}
        found.platform = mock.Mock()
        found.spend_usd, found.status_at = 7.5, 0.0
        found.report()
        self.assertEqual(found.platform.call.call_args.args[2]["spendCents"], 750)
        self.assertEqual(found.config["spendCents"], 9_750)
        self.assertAlmostEqual(found.spend_usd, 0.0)


class TaskWaitsForCreditTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.loop = TaskLoop.__new__(TaskLoop)
        self.loop.memory = Memory(os.path.join(folder.name, "memory.db"))
        self.loop.platform = mock.Mock()
        self.loop.agent = SimpleNamespace(config={}, spend_usd=0.0)
        self.loop.log = lambda _: None
        self.loop.report_up = mock.Mock()
        self.loop.content = mock.Mock(return_value={"summary": "Time in 10 countries"})

    def test_times_it_waited_for_credit_are_not_crashes(self) -> None:
        item = {"id": "p1", "task": {"id": "t1"}, "leaseToken": "l"}
        for _ in range(4):
            self.loop.credit_wait(item, 300)
        self.loop.platform.call.assert_called_with("POST", "/agent-runtime/inbox/extend", {"leaseToken": "l", "leaseSeconds": 300})
        self.loop.platform.call.reset_mock()
        with mock.patch("agent_runtime.tasks.LeaseKeeper", side_effect=RuntimeError("went on to the work")), self.assertRaises(RuntimeError):
            self.loop.handle_task({**item, "receiveCount": 6})
        self.loop.report_up.assert_not_called()

    def test_real_crashes_still_fail_it_and_say_what_it_was(self) -> None:
        self.loop.handle_task({"id": "p1", "task": {"id": "t1"}, "leaseToken": "l", "receiveCount": 5})
        self.loop.platform.call.assert_called_once_with("PUT", "/agent-runtime/tasks/t1", {"leaseToken": "l", "status": "FAILED", "reason": "keeps-crashing"})
        self.assertIn("Time in 10 countries", self.loop.report_up.call_args.args[1])
        self.assertTrue(self.loop.report_up.call_args.kwargs["internal"])


if __name__ == "__main__":
    unittest.main()
