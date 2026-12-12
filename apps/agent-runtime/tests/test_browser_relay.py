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
    one.seen = ["t1"]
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


def a_tabbed_relay(*tabs: str) -> tuple[relay.Relay, list[mock.Mock]]:
    """A relay on tab `tabs[0]` of a browser with these tabs; each tab connection it opens is kept in the list."""
    one = a_relay()
    connections: list[mock.Mock] = []

    def connect(url: str, on_event) -> mock.Mock:
        connection = mock.Mock(url=url)
        connection.closed.is_set.return_value = False
        connections.append(connection)
        return connection

    one.port, one.devtools, one.browser = 9222, None, mock.Mock()
    one.tabs = {tab: {"id": tab, "title": tab, "url": f"https://{tab}.example"} for tab in tabs}
    one.seen, one.opened, one.tabs_changed, one.before = [], [], False, set(tabs)
    one.lock, one.pressed = relay.threading.Lock(), {}
    patcher = mock.patch.object(relay, "DevTools", side_effect=connect)
    patcher.start()
    one.show(tabs[0])
    return one, connections


def methods(connection: mock.Mock) -> list[str]:
    return [call.args[0] for call in connection.send.call_args_list]


class TabsTest(unittest.TestCase):
    def tearDown(self) -> None:
        mock.patch.stopall()

    def test_only_the_shown_tab_streams(self) -> None:
        one, connections = a_tabbed_relay("a", "b")
        self.assertEqual(methods(connections[0]), ["Page.enable", "Page.bringToFront", "Page.startScreencast"])
        one.command({"action": "show", "id": "b"})
        #-- the first tab's stream stops and its connection closes before the second one streams
        self.assertEqual(methods(connections[0])[-1], "Page.stopScreencast")
        connections[0].close.assert_called_once()
        self.assertEqual(connections[1].url, "ws://127.0.0.1:9222/devtools/page/b")
        self.assertEqual(methods(connections[1]), ["Page.enable", "Page.bringToFront", "Page.startScreencast"])
        self.assertEqual(one.shown, "b")
        self.assertEqual(one.url, "https://b.example")

    def test_a_tab_the_page_opens_is_shown_and_its_closing_goes_back(self) -> None:
        one, connections = a_tabbed_relay("a")
        one.on_browser({"method": "Target.targetCreated", "params": {"targetInfo": {"targetId": "c", "type": "page", "url": "https://accounts.example", "openerId": "a"}}})
        #-- a page the owner didn't open from this one (the agent's own, a worker) isn't followed
        one.on_browser({"method": "Target.targetCreated", "params": {"targetInfo": {"targetId": "w", "type": "service_worker", "url": "https://x"}}})
        self.assertTrue(one.follow_tabs())
        self.assertEqual(one.shown, "c")
        self.assertNotIn("w", one.tabs)
        one.on_browser({"method": "Target.targetDestroyed", "params": {"targetId": "c"}})
        connections[-1].closed.is_set.return_value = True
        self.assertTrue(one.follow_tabs())
        self.assertEqual(one.shown, "a")
        self.assertEqual(connections[-1].url, "ws://127.0.0.1:9222/devtools/page/a")

    def test_input_to_a_popup_that_closed_itself_goes_nowhere_and_the_tab_before_is_shown(self) -> None:
        """A Google sign-in popup closes itself once done, with the owner's mouse moves still on their way to it."""
        gone = relay.DevTools.__new__(relay.DevTools)
        gone.lock, gone.next_id, gone.closed = relay.threading.Lock(), 0, relay.threading.Event()
        gone.ws = mock.Mock()
        gone.ws.send.side_effect = ConnectionError("no close frame received or sent")
        gone.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 1, "y": 1})
        self.assertTrue(gone.closed.is_set())
        gone.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 2, "y": 2})
        self.assertEqual(gone.ws.send.call_count, 1)
        #-- the relay plays the rest of the batch into it without failing, then goes back to the page that opened it
        one, connections = a_tabbed_relay("a")
        one.on_browser({"method": "Target.targetCreated", "params": {"targetInfo": {"targetId": "popup", "type": "page", "url": "https://accounts.google.com/x", "openerId": "a"}}})
        one.follow_tabs()
        one.devtools, one.inputs, one.width, one.height = gone, 0, 1280.0, 800.0
        one.play([{"type": "move", "x": 0.5, "y": 0.5}, {"type": "down", "x": 0.5, "y": 0.5}])
        one.on_browser({"method": "Target.targetDestroyed", "params": {"targetId": "popup"}})
        self.assertTrue(one.follow_tabs())
        self.assertEqual((one.shown, connections[-1].url), ("a", "ws://127.0.0.1:9222/devtools/page/a"))

    def test_no_tab_left_ends_it(self) -> None:
        one, connections = a_tabbed_relay("a")
        one.on_browser({"method": "Target.targetDestroyed", "params": {"targetId": "a"}})
        connections[0].closed.is_set.return_value = True
        self.assertFalse(one.follow_tabs())

    def test_the_tabs_go_to_the_owner_when_they_change(self) -> None:
        one, _ = a_tabbed_relay("a")
        one.send_tabs()
        one.on_browser({"method": "Target.targetInfoChanged", "params": {"targetInfo": {"targetId": "a", "type": "page", "title": "Sign in", "url": "https://accounts.example/x"}}})
        one.send_tabs()
        one.send_tabs()
        tabs = [value for kind, value in sent(one) if kind == "tabs"]
        self.assertEqual(tabs[0]["shown"], "a")
        self.assertEqual(tabs[-1]["tabs"], [{"id": "a", "title": "Sign in", "url": "https://accounts.example/x"}])
        #-- the shown tab's address goes with its pictures
        self.assertEqual(one.url, "https://accounts.example/x")
        self.assertEqual(len(tabs), 2)

    def test_the_owners_commands(self) -> None:
        one, connections = a_tabbed_relay("a")
        one.command({"action": "close", "id": "a"})
        one.browser.send.assert_not_called()
        #-- moving the page is the owner's clicks, not a command
        one.command({"action": "go", "url": "https://elsewhere.example"})
        one.command({"action": "reload"})
        sent_to_tab = [call.args for call in connections[0].send.call_args_list][3:]
        self.assertEqual(sent_to_tab, [("Page.reload",)])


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
