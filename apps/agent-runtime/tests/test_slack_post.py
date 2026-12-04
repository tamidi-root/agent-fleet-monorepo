import re
import unittest
from unittest import mock

from agent_runtime import slack
from agent_runtime.connectors import SLACK_SENDS


class SlackPostTest(unittest.TestCase):
    def test_a_direct_message_opens_the_conversation_first(self) -> None:
        calls = []

        def fake(method, token, params=None, timeout=10):
            calls.append((method, params))
            return {"ok": True, "channel": {"id": "D1"}} if method == "conversations.open" else {"ok": True, "ts": "1.2"}

        with mock.patch.object(slack, "call", fake):
            channel = slack.conversation("xoxp-x", "U123")
            ts = slack.post("xoxp-x", channel, None, "Chào mọi người!")
        self.assertEqual(channel, "D1")
        self.assertEqual(ts, "1.2")
        self.assertEqual(calls[1], ("chat.postMessage", {"channel": "D1", "thread_ts": None, "text": "Chào mọi người!", "reply_broadcast": None}))
        #-- a channel is used as given
        self.assertEqual(slack.conversation("xoxp-x", "C0A8DFZE7GF"), "C0A8DFZE7GF")

    def test_a_reaction_given_twice_is_fine(self) -> None:
        def fake(method, token, params=None, timeout=10):
            raise slack.SlackError("reactions.add: already_reacted")

        with mock.patch.object(slack, "call", fake):
            slack.react("xoxp-x", "C1", "1.2", ":wave:")

    def test_slacks_own_send_tools_are_filtered_out(self) -> None:
        pattern = re.compile("^(?:" + SLACK_SENDS + "slack_.*)$")
        self.assertIsNone(pattern.match("slack_slack_send_message"))
        self.assertIsNone(pattern.match("slack_slack_schedule_message"))
        self.assertIsNotNone(pattern.match("slack_slack_search_public"))
        self.assertIsNotNone(pattern.match("slack_slack_read_channel"))
        self.assertIsNotNone(pattern.match("slack_slack_send_message_draft"))


if __name__ == "__main__":
    unittest.main()
