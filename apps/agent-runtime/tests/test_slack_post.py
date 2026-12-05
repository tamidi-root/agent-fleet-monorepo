import unittest
from unittest import mock

from agent_runtime import slack


class SlackPostTest(unittest.TestCase):
    def test_a_direct_message_opens_the_conversation_first(self) -> None:
        calls = []

        def fake(method, token, params=None, timeout=10):
            calls.append((method, params))
            return {"ok": True, "channel": {"id": "D1"}} if method == "conversations.open" else {"ok": True, "ts": "1.2"}

        with mock.patch.object(slack, "call", fake):
            channel = slack.conversation("xoxb-x", "U123")
            ts = slack.post("xoxb-x", channel, None, "Chào mọi người!")
        self.assertEqual(channel, "D1")
        self.assertEqual(ts, "1.2")
        self.assertEqual(calls[1], ("chat.postMessage", {"channel": "D1", "thread_ts": None, "text": "Chào mọi người!", "reply_broadcast": None}))
        #-- a channel is used as given
        self.assertEqual(slack.conversation("xoxb-x", "C0A8DFZE7GF"), "C0A8DFZE7GF")

    def test_a_reaction_given_twice_is_fine(self) -> None:
        def fake(method, token, params=None, timeout=10):
            raise slack.SlackError("reactions.add: already_reacted")

        with mock.patch.object(slack, "call", fake):
            slack.react("xoxb-x", "C1", "1.2", ":wave:")


if __name__ == "__main__":
    unittest.main()
