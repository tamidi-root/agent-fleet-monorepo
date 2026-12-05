import os
import tempfile
import time
import unittest
from unittest import mock

from agent_runtime import main
from agent_runtime.llm import Provider
from agent_runtime.memory import Memory


class SaidSinceTest(unittest.TestCase):
    """What was said on a conversation after a moment (what a closing session is remembered from)."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.agent = main.Agent.__new__(main.Agent)
        self.agent.memory = self.memory
        self.agent.config = {"tenantId": "t", "agentId": "a", "role": "SECRETARY"}
        self.agent.knowledge = mock.Mock(projects=[])
        self.agent.spend_usd = 0.0
        self.agent.keys = mock.Mock()
        self.agent.keys.open_json.return_value = {"text": "open a new browser session and log in to your webmail"}
        self.agent.platform = mock.Mock()
        self.agent.work = mock.Mock(chat_seen_at=0, answered=set())
        self.agent.work.owner_replies.return_value = []
        self.agent.worker, self.agent.pruned_at = None, time.time()
        self.agent.provider = mock.Mock(return_value=Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"]))

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def test_said_since_is_what_came_after_a_moment(self) -> None:
        self.memory.digest("console:a", "user", "before")
        moment = int(time.time() * 1000)
        time.sleep(0.01)
        self.memory.digest("console:a", "assistant", "after")
        self.memory.digest("other", "user", "elsewhere")
        self.assertEqual(self.memory.said_since("console:a", moment), [{"role": "assistant", "text": "after"}])

if __name__ == "__main__":
    unittest.main()
