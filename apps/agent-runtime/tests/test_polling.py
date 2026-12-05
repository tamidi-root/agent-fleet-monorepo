"""One strategy for every poll (polling.py): back off while nothing is found, ask again at once when something is."""

import threading
import unittest

from agent_runtime import polling
from agent_runtime.polling import Backoff, BackoffConfig


class BackoffTest(unittest.TestCase):
    def setUp(self) -> None:
        self.now = [100.0]
        self.poll = Backoff(BackoffConfig((20, 60, 300)), clock=lambda: self.now[0])

    def test_the_first_ask_is_now_then_each_empty_one_waits_longer_up_to_the_last_step(self) -> None:
        self.assertTrue(self.poll.due())
        waits = []
        for _ in range(5):
            self.poll.found(False)
            waits.append(self.poll.left())
            self.assertFalse(self.poll.due())
            self.now[0] = self.poll.at
        self.assertEqual(waits, [20, 60, 300, 300, 300])

    def test_something_found_asks_again_at_once_and_starts_over(self) -> None:
        self.poll.found(False)
        self.poll.found(False)
        self.poll.found(True)
        self.assertTrue(self.poll.due())
        self.poll.found(False)
        self.assertEqual(self.poll.left(), 20)

    def test_soon_brings_the_next_ask_within_the_first_step_never_later(self) -> None:
        for _ in range(3):
            self.poll.found(False)
        self.assertEqual(self.poll.left(), 300)
        self.poll.soon()
        self.assertEqual((self.poll.left(), self.poll.misses), (20, 0))
        self.poll.soon(now=True)
        self.assertTrue(self.poll.due())
        #-- already due sooner: soon() doesn't push it back
        self.poll.found(True)
        self.poll.soon()
        self.assertTrue(self.poll.due())

    def test_wait_stops_when_told(self) -> None:
        stop = threading.Event()
        stop.set()
        poll = Backoff(BackoffConfig((3600,)))
        poll.found(False)
        self.assertFalse(poll.wait(stop))

    def test_a_config_needs_steps(self) -> None:
        for steps in ((), (5, -1)):
            with self.assertRaises(ValueError):
                BackoffConfig(steps)

    def test_platform_polls_back_off_further_than_the_computers_own(self) -> None:
        for platform in (polling.INBOX, polling.FOLLOW_UPS, polling.OWNER_ANSWER):
            self.assertGreaterEqual(platform.steps[0], 10)
            self.assertGreaterEqual(platform.steps[-1], 60)
        self.assertEqual(polling.INBOX.steps, (20, 60, 120, 240, 300))


if __name__ == "__main__":
    unittest.main()
