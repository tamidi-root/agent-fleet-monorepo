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
        self.loop.agent = SimpleNamespace(config={"tenantId": "tn"}, spend_usd=0.0)
        self.loop.log = lambda _: None
        self.loop.report_up = mock.Mock()
        self.loop.content = mock.Mock(return_value={"summary": "Time in 10 countries"})
        self.loop.seal = mock.Mock(side_effect=lambda value, context, readers: {"sealed": value, "readers": readers})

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
        self.loop.handle_task({"id": "p1", "task": {"id": "t1", "ref": "r1"}, "leaseToken": "l", "receiveCount": 5})
        self.loop.platform.call.assert_called_once_with("PUT", "/agent-runtime/tasks/t1", {"leaseToken": "l", "status": "FAILED", "reason": "keeps-crashing", "failure": mock.ANY})
        self.assertIn("Time in 10 countries", self.loop.report_up.call_args.args[1])
        self.assertTrue(self.loop.report_up.call_args.kwargs["internal"])



class FailureSaysWhyTest(unittest.TestCase):
    """A task that keeps failing: each try's error is kept, the next try is told it, the same error three times fails it at
    once, and the failure carries the error (sealed, read on the board) and says it to whoever gave the task."""

    def setUp(self) -> None:
        TaskWaitsForCreditTest.setUp(self)  # type: ignore[arg-type]
        self.item = {"id": "p1", "task": {"id": "t1", "ref": "r1", "createdByUserId": "u1"}, "leaseToken": "l"}

    def crash(self) -> TypeError:
        try:
            {"x": 1}["x"]()  # type: ignore[operator]
        except TypeError as error:
            return error
        raise AssertionError("no error")

    def test_the_same_error_three_times_fails_it_at_once_with_that_error(self) -> None:
        for _ in range(3):
            self.loop.note_error(self.item, self.crash())
        self.loop.handle_task({**self.item, "receiveCount": 4})
        method, path, body = self.loop.platform.call.call_args.args
        self.assertEqual((method, path, body["status"], body["reason"]), ("PUT", "/agent-runtime/tasks/t1", "FAILED", "keeps-crashing"))
        sealed = body["failure"]["envelope"]["sealed"]
        self.assertIn("TypeError: 'int' object is not callable", sealed["error"])
        self.assertEqual(sealed["tries"], 3)
        report = self.loop.report_up.call_args.args[1]
        self.assertIn("'int' object is not callable", report)
        self.assertIn("Try again", report)

    def test_different_errors_go_on_until_the_inbox_gives_up(self) -> None:
        self.loop.note_error(self.item, self.crash())
        self.loop.note_error(self.item, ValueError("the reply wasn't JSON"))
        self.loop.note_error(self.item, self.crash())
        self.assertEqual(self.loop.last_error(self.item)["same"], 1)
        self.assertEqual(self.loop.last_error(self.item)["tries"], 3)
        with mock.patch("agent_runtime.tasks.LeaseKeeper", side_effect=RuntimeError("went on to the work")), self.assertRaises(RuntimeError):
            self.loop.handle_task({**self.item, "receiveCount": 4})
        self.assertIn("'int' object is not callable", self.loop.last_try_error)
        self.assertIn("Your last try at this task stopped with an error", self.loop.last_try_text())

    def test_a_failure_with_no_error_recorded_says_so(self) -> None:
        self.loop.handle_task({**self.item, "receiveCount": 5})
        sealed = self.loop.platform.call.call_args.args[2]["failure"]["envelope"]["sealed"]
        self.assertIn("no error was recorded", sealed["error"])

    def test_a_runtime_bug_says_where_it_was_raised(self) -> None:
        from agent_runtime import tasks
        from agent_runtime.llm import ModelError

        try:
            tasks.TaskLoop.answers_text(None, "x")  # type: ignore[arg-type]
        except TypeError as error:
            self.assertRegex(tasks.describe_error(error), r"^TypeError: .* \(at tasks\.py:\d+ in answers_text\)$")
        self.assertEqual(tasks.describe_error(ModelError("No valid JSON after a retry")), "ModelError: No valid JSON after a retry")


if __name__ == "__main__":
    unittest.main()
