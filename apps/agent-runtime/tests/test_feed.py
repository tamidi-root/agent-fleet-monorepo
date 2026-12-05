import unittest

from agent_runtime.inner import Feed
from agent_runtime.polling import BackoffConfig


class FakeConversation:
    def __init__(self) -> None:
        self.sent: list[str] = []

    def send_message(self, text: str) -> None:
        self.sent.append(text)


class FeedTest(unittest.TestCase):
    """The owner's messages reach a run while it works, like messages typed into a running Claude Code turn."""

    def test_messages_go_into_the_running_conversation(self) -> None:
        conversation = FakeConversation()
        queue = [["first"], [], ["second", "third"]]
        with Feed(conversation, lambda: queue.pop(0) if queue else [], every=BackoffConfig((3600,))) as feed:
            feed.poll()
            feed.poll()
            feed.poll()
        self.assertEqual(conversation.sent, ["first", "second", "third"])

    def test_one_that_came_as_the_run_ended_runs_it_again_then_the_feed_closes(self) -> None:
        conversation = FakeConversation()
        queue = [["late"], []]
        with Feed(conversation, lambda: queue.pop(0) if queue else [], every=BackoffConfig((3600,))) as feed:
            self.assertTrue(feed.close_unless_fed())
            self.assertFalse(feed.close_unless_fed())
            #-- closed: nothing more is taken (it stays in the inbox for the chat loop)
            queue.append(["after the end"])
            feed.poll()
        self.assertEqual(conversation.sent, ["late"])
        self.assertEqual(queue, [["after the end"]])

    def test_a_failing_source_leaves_the_run_alone(self) -> None:
        conversation = FakeConversation()

        def broken() -> list[str]:
            raise RuntimeError("platform down")

        with Feed(conversation, broken, every=BackoffConfig((3600,))) as feed:
            feed.poll()
            self.assertFalse(feed.close_unless_fed())
        self.assertEqual(conversation.sent, [])

    def test_no_source_no_thread(self) -> None:
        with Feed(FakeConversation(), None) as feed:
            self.assertFalse(feed.thread.is_alive())
            self.assertFalse(feed.close_unless_fed())


if __name__ == "__main__":
    unittest.main()
