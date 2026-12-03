import json
import threading
import unittest
from unittest import mock

from agent_runtime import slack


class PlaceTest(unittest.TestCase):
    def test_a_message_someone_said_with_its_thread(self) -> None:
        event = {"type": "message", "channel": "C1", "channel_type": "channel", "user": "U1", "ts": "2.0", "thread_ts": "1.0", "text": "hi"}
        self.assertEqual(slack.place_of(event), {"channel": "C1", "channelType": "channel", "ts": "2.0", "user": "U1", "threadTs": "1.0"})

    def test_a_file_with_a_comment_counts_and_the_channel_type_comes_from_the_id(self) -> None:
        place = slack.place_of({"type": "message", "subtype": "file_share", "channel": "D9", "user": "U1", "ts": "1.0"})
        self.assertEqual(place and place["channelType"], "im")
        self.assertNotIn("threadTs", place or {})

    def test_edits_deletions_joins_and_bots_are_not_messages(self) -> None:
        for event in (
            {"type": "message", "subtype": "message_changed", "channel": "C1", "ts": "1.0", "message": {"user": "U1"}},
            {"type": "message", "subtype": "message_deleted", "channel": "C1", "ts": "1.0", "hidden": True},
            {"type": "message", "subtype": "channel_join", "channel": "C1", "user": "U1", "ts": "1.0"},
            {"type": "message", "channel": "C1", "user": "U1", "ts": "1.0", "bot_id": "B1"},
            {"type": "reaction_added", "user": "U1"},
        ):
            self.assertIsNone(slack.place_of(event), event)

    def test_mentions_once_each_with_or_without_a_label(self) -> None:
        self.assertEqual(slack.mentions("<@U1> and <@W2|lisa>, again <@U1>; not <#C1> or <!here>"), ["U1", "W2"])


class FakeSocket:
    def __init__(self, frames: list[dict]) -> None:
        self.frames = [json.dumps(frame) for frame in frames]
        self.sent: list[dict] = []

    def __enter__(self) -> "FakeSocket":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def __iter__(self):
        return iter(self.frames)

    def send(self, text: str) -> None:
        self.sent.append(json.loads(text))


class ListenerTest(unittest.TestCase):
    def test_an_event_is_acknowledged_only_once_passed_on(self) -> None:
        socket = FakeSocket([
            {"type": "hello"},
            {"type": "events_api", "envelope_id": "e1", "payload": {"event_id": "Ev1"}},
            {"type": "events_api", "envelope_id": "e2", "payload": {"event_id": "Ev2"}},
            {"type": "slash_commands", "envelope_id": "e3", "payload": {}},
            {"type": "disconnect"},
            {"type": "events_api", "envelope_id": "e4", "payload": {"event_id": "Ev4"}},
        ])
        handled: list[str] = []

        def handle(payload: dict) -> None:
            if payload["event_id"] == "Ev2":
                raise RuntimeError("platform down")
            handled.append(payload["event_id"])

        listener = slack.Listener(lambda: "xapp-token", handle, lambda _: None)
        with mock.patch.object(slack, "call", return_value={"ok": True, "url": "wss://example"}), mock.patch("websockets.sync.client.connect", return_value=socket):
            listener.connect("xapp-token")
        #-- Ev2 isn't acknowledged (Slack sends it again); nothing after a disconnect is read on this connection
        self.assertEqual(handled, ["Ev1"])
        self.assertEqual([frame["envelope_id"] for frame in socket.sent], ["e1", "e3"])

    def test_no_token_no_connection(self) -> None:
        listener = slack.Listener(lambda: None, lambda _: None, lambda _: None)
        with mock.patch.object(slack, "call") as called:
            thread = threading.Thread(target=listener.run, daemon=True)
            thread.start()
            listener.stop()
            thread.join(timeout=5)
        called.assert_not_called()


class AvatarTest(unittest.TestCase):
    """Connected to Slack, the agent's Slack photo is its platform avatar: once for each account and avatar."""

    def run_it(self, state: str, avatar: str, token: str, set_photo: mock.Mock) -> None:
        import io
        import os
        import types

        from agent_runtime import main

        agent = types.SimpleNamespace(config={"avatarUrl": avatar}, connectors=mock.Mock(slack=lambda: ("tamidi Slack", token)))
        with mock.patch.dict(os.environ, {"FLEET_STATE": state}), mock.patch.object(main.slack, "set_photo", set_photo), \
                mock.patch.object(main.urllib.request, "urlopen", return_value=io.BytesIO(b"png")):
            main.Agent.slack_avatar(agent)  # type: ignore[arg-type]

    def test_set_once_then_again_for_a_new_avatar_or_account(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as state:
            set_photo = mock.Mock()
            self.run_it(state, "https://cdn.example/avatars/agent/a.png?sig=1", "xoxp-one", set_photo)
            self.run_it(state, "https://cdn.example/avatars/agent/a.png?sig=2", "xoxp-one", set_photo)
            self.assertEqual(set_photo.call_count, 1)
            self.assertEqual(set_photo.call_args.args[:2], ("xoxp-one", b"png"))
            self.run_it(state, "https://cdn.example/avatars/agent/b.png", "xoxp-one", set_photo)
            self.run_it(state, "https://cdn.example/avatars/agent/b.png", "xoxp-two", set_photo)
            self.assertEqual(set_photo.call_count, 3)

    def test_a_refusal_is_tried_again_an_hour_later(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as state:
            refused = mock.Mock(side_effect=slack.SlackError("users.setPhoto: missing_scope"))
            self.run_it(state, "https://cdn.example/a.png", "xoxp-one", refused)
            self.run_it(state, "https://cdn.example/a.png", "xoxp-one", refused)
            self.assertEqual(refused.call_count, 1)
            import time

            with mock.patch.object(time, "time", return_value=time.time() + 3700):
                self.run_it(state, "https://cdn.example/a.png", "xoxp-one", refused)
            self.assertEqual(refused.call_count, 2)


if __name__ == "__main__":
    unittest.main()
