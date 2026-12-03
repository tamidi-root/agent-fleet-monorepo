import base64
import json
import os
import tempfile
import unittest
from unittest import mock

from cryptography.exceptions import InvalidTag

from agent_runtime import browser_relay as relay
from agent_runtime import sound


class SealTest(unittest.TestCase):
    def test_sealed_for_the_session_and_the_sender(self) -> None:
        key = relay.new_key()
        nonce, data = relay.seal(key, "s1", "agent", {"jpeg": "abc", "width": 1920})
        self.assertEqual(relay.unseal(key, "s1", "agent", nonce, data), {"jpeg": "abc", "width": 1920})
        #-- not as the other side, not on another session, not with another key
        for args in ((key, "s1", "owner"), (key, "s2", "agent"), (relay.new_key(), "s1", "agent")):
            with self.assertRaises(InvalidTag):
                relay.unseal(*args, nonce, data)


class InputTest(unittest.TestCase):
    def test_a_click_and_a_drag_at_the_page_size(self) -> None:
        pressed: dict = {}
        down = relay.input_commands({"type": "down", "x": 0.5, "y": 0.25}, 1920, 1080, pressed)
        self.assertEqual(down, [("Input.dispatchMouseEvent", {"type": "mousePressed", "x": 960.0, "y": 270.0, "button": "left", "buttons": 1, "clickCount": 1})])
        move = relay.input_commands({"type": "move", "x": 2, "y": -1}, 1920, 1080, pressed)
        self.assertEqual(move[0][1], {"type": "mouseMoved", "x": 1920.0, "y": 0.0, "button": "left", "buttons": 1})
        relay.input_commands({"type": "up", "x": 1, "y": 0}, 1920, 1080, pressed)
        self.assertEqual(relay.input_commands({"type": "move", "x": 0, "y": 0}, 1920, 1080, pressed)[0][1], {"type": "mouseMoved", "x": 0.0, "y": 0.0})

    def test_keys_type_text_and_name_the_others(self) -> None:
        self.assertEqual(relay.input_commands({"type": "key", "down": True, "key": "a", "code": "KeyA", "text": "a"}, 1, 1, {}),
                         [("Input.dispatchKeyEvent", {"type": "keyDown", "text": "a", "key": "a", "code": "KeyA"})])
        self.assertEqual(relay.input_commands({"type": "key", "down": True, "key": "Enter", "code": "Enter"}, 1, 1, {}),
                         [("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})])
        self.assertEqual(relay.input_commands({"type": "eval", "code": "x"}, 1, 1, {}), [])


class PlacesTest(unittest.TestCase):
    def test_the_socket_beside_the_api(self) -> None:
        self.assertEqual(relay.socket_url("https://api.staging.agents.example.com"), "wss://wss.staging.agents.example.com")
        self.assertEqual(relay.socket_url("http://localhost:4000"), "ws://localhost:4000")

    def test_the_browsers_debugging_port(self) -> None:
        with tempfile.TemporaryDirectory() as proc:
            for pid, args in (("1", [b"bash"]), ("42", [b"chromium", b"--headless", b"--remote-debugging-port=51659"]), ("self", [b"x"])):
                os.makedirs(os.path.join(proc, pid))
                with open(os.path.join(proc, pid, "cmdline"), "wb") as handle:
                    handle.write(b"\0".join(args))
            self.assertEqual(relay.debugging_port(proc), 51659)


def a_relay() -> relay.Relay:
    """A relay without its sockets: what it sends is kept in `sent`, its DevTools commands in `devtools.send`."""
    one = relay.Relay.__new__(relay.Relay)
    one.socket, one.devtools, one.recorder = mock.Mock(), mock.Mock(), mock.Mock()
    one.session, one.key, one.log = "s1", relay.new_key(), lambda line: None
    one.width, one.height, one.url, one.peer = 1920.0, 1080.0, "https://slack.com", True
    one.preset, one.quality, one.frame_id, one.sound, one.audio_seq = relay.DEFAULT_QUALITY, 0, 0, False, 0
    return one


def sent(one: relay.Relay) -> list[tuple[str, dict]]:
    return [(call.args[0]["kind"], relay.unseal(one.key, "s1", "agent", call.args[0]["nonce"], call.args[0]["data"])) for call in one.socket.send.call_args_list]


class FrameTest(unittest.TestCase):
    def test_a_big_frame_goes_in_parts_that_join_back(self) -> None:
        one = a_relay()
        jpeg = "A" * (relay.PART_CHARS * 2 + 10)
        self.assertTrue(one.send_frame(jpeg))
        parts = [value for kind, value in sent(one) if kind == "frame"]
        self.assertEqual([(part["id"], part["part"], part["parts"]) for part in parts], [(1, 0, 3), (1, 1, 3), (1, 2, 3)])
        self.assertEqual("".join(part["jpeg"] for part in parts), jpeg)
        self.assertEqual(parts[0]["quality"], "medium")
        #-- each part, as the socket sends it, fits one WebSocket frame (API Gateway: 32 KB)
        for call in one.socket.send.call_args_list:
            framed = json.dumps({"type": "__PLAIN__", "data": {"channel": relay.CHANNEL, "message": call.args[0]}})
            self.assertLess(len(framed.encode()), relay.MAX_FRAME_BYTES)

    def test_too_big_even_in_parts(self) -> None:
        one = a_relay()
        self.assertFalse(one.send_frame("A" * (relay.PART_CHARS * relay.MAX_PARTS + 1)))
        one.socket.send.assert_not_called()


class SettingsTest(unittest.TestCase):
    def test_the_quality_starts_the_screencast_again_at_its_size(self) -> None:
        one = a_relay()
        one.apply({"quality": "high", "sound": False})
        methods = [call.args[0] for call in one.devtools.send.call_args_list]
        self.assertEqual(methods, ["Page.stopScreencast", "Page.startScreencast"])
        self.assertEqual(one.devtools.send.call_args.args[1], {"format": "jpeg", "quality": 85, "maxWidth": 1920, "maxHeight": 1080, "everyNthFrame": 1})
        #-- an unknown quality changes nothing
        one.apply({"quality": "ultra"})
        self.assertEqual(one.preset, "high")

    def test_sound_on_sends_what_the_page_plays_and_off_stops_it(self) -> None:
        one = a_relay()
        one.recorder.start.return_value = True
        one.apply({"quality": "medium", "sound": True})
        one.recorder.start.assert_called_once()
        one.on_sound(b"\x10\x00" * 8)
        self.assertEqual(sent(one), [("audio", {"seq": 1, "rate": sound.RATE, "pcm": base64.b64encode(b"\x10\x00" * 8).decode()})])
        one.apply({"quality": "medium", "sound": False})
        one.recorder.stop.assert_called_once()
        one.on_sound(b"\x10\x00")
        self.assertEqual(len(sent(one)), 1)

    def test_no_sound_card_the_owner_is_told(self) -> None:
        one = a_relay()
        one.recorder.start.return_value = False
        one.apply({"sound": True})
        self.assertFalse(one.sound)
        self.assertEqual(sent(one), [("audio", {"seq": 0, "rate": 0, "sound": False})])


class SoundTest(unittest.TestCase):
    def test_silence_is_not_sent(self) -> None:
        self.assertTrue(sound.silent(b"\x00\x00" * 100))
        self.assertTrue(sound.silent(b""))
        self.assertFalse(sound.silent(b"\xff\x7f\x01\x80" * 50))

    def test_no_pulseaudio_no_sound_card(self) -> None:
        with mock.patch.object(sound.shutil, "which", return_value=None):
            self.assertFalse(sound.start_sound_card(lambda line: None))
            self.assertFalse(sound.Recorder(lambda chunk: None).start())


if __name__ == "__main__":
    unittest.main()
