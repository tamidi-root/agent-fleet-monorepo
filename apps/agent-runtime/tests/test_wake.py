import threading
import types
import unittest
import unittest.mock

from agent_runtime import main, polling, wake


class FakeSocket:
    """Gives its messages one per receive, then stops the wake socket and raises as a dropped connection."""

    def __init__(self, messages, owner):
        self.messages, self.owner, self.pings, self.closed = list(messages), owner, 0, False

    def receive(self, timeout):
        if self.messages:
            return self.messages.pop(0)
        self.owner.stop()
        raise ConnectionError("closed")

    def ping(self):
        self.pings += 1

    def close(self):
        self.closed = True


class WakeSocketTest(unittest.TestCase):
    def test_signals_after_connect(self):
        got = []
        socket = wake.WakeSocket("ws://x", lambda: "token", got.append, lambda line: None)
        fake = FakeSocket([None, {"kind": "WARM"}, {"kind": "nonsense"}, "text", {"kind": "INBOX"}], socket)
        with unittest.mock.patch.object(wake.relay, "ClaireSocket", lambda url, token, channel: fake), \
                unittest.mock.patch.object(wake, "RETRY_STEPS", (0,)):
            socket.run()
        #-- the inbox once on connect (what came meanwhile), then each signal; anything else is ignored
        self.assertEqual(got, ["INBOX", "CONFIG", "MEMORY", "WARM", "INBOX"])
        self.assertTrue(fake.closed)

    def test_retries_until_connected(self):
        got, tries = [], []
        socket = wake.WakeSocket("ws://x", lambda: "token", got.append, lambda line: None)

        def connect(url, token, channel):
            tries.append(channel)
            if len(tries) < 3:
                raise OSError("refused")
            return FakeSocket([], socket)

        with unittest.mock.patch.object(wake.relay, "ClaireSocket", connect), unittest.mock.patch.object(wake, "RETRY_STEPS", (0,)):
            socket.run()
        self.assertEqual(tries, ["agent"] * 3)
        self.assertEqual(got, ["INBOX", "CONFIG", "MEMORY"])


class SignalledTest(unittest.TestCase):
    def agent(self):
        clock = [1000.0]
        polls = {name: polling.Backoff(config, clock=lambda: clock[0]) for name, config in main.POLLS.items()}
        for poll in polls.values():
            poll.found(False)
            poll.found(False)
        fake = types.SimpleNamespace(channels=types.SimpleNamespace(arrived=threading.Event()), poll=polls.__getitem__)
        return fake, polls

    def test_inbox_signal_asks_now_and_ends_the_wait(self):
        fake, polls = self.agent()
        self.assertFalse(polls["inbox"].due())
        with unittest.mock.patch.object(main, "preload") as preload:
            main.Agent.signalled(fake, wake.INBOX)
        self.assertTrue(polls["inbox"].due())
        self.assertTrue(polls["follow_ups"].due())
        self.assertTrue(fake.channels.arrived.is_set())
        preload.assert_not_called()

    def test_warm_signal_loads_the_tooling(self):
        fake, _ = self.agent()
        with unittest.mock.patch.object(main, "preload") as preload:
            main.Agent.signalled(fake, wake.WARM)
        preload.assert_called_once()


if __name__ == "__main__":
    unittest.main()
