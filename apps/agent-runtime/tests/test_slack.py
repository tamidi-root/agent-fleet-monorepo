import unittest
from unittest import mock

from agent_runtime import slack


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
