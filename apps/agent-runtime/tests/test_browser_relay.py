import os
import tempfile
import unittest

from cryptography.exceptions import InvalidTag

from agent_runtime import browser_relay as relay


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


if __name__ == "__main__":
    unittest.main()
