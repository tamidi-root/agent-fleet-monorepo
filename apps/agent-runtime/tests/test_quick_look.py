import os
import tempfile
import time
import unittest
from unittest import mock

from agent_runtime import main
from agent_runtime.llm import Provider
from agent_runtime.memory import Memory


class QuickLookTest(unittest.TestCase):
    """A question the owner expects answered now ("can you read the email bodies?") gets a quick look with the tools and a
    short answer in the chat, not a task; work worth reviewing is still taken on, in a colleague's words."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.agent = main.Agent.__new__(main.Agent)
        self.agent.memory = self.memory
        self.agent.config = {"tenantId": "t", "agentId": "a", "role": "SECRETARY"}
        self.agent.spend_usd = 0.0
        self.agent.keys = mock.Mock()
        self.agent.keys.open_json.return_value = {"text": "can you read the email content over IMAP?"}
        self.agent.platform = mock.Mock()
        self.agent.work = mock.Mock(chat_seen_at=0, answered=set())
        self.agent.work.owner_replies.return_value = []
        self.agent.provider = mock.Mock(return_value=Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"]))
        self.agent.files_for_model = mock.Mock(return_value=[])
        self.memory.working_set = mock.Mock(return_value=[])

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def chat(self, action: str) -> str:
        message = {"id": "m1", "threadKey": "console:a", "dedupeKey": "d", "envelope": {}, "createdAt": int(time.time() * 1000)}
        with mock.patch.object(main, "QUIET_S", 0), mock.patch.object(main, "complete_json", return_value=({"action": action, "confidence": 0.9}, 0.0)), \
                mock.patch.object(main, "complete", return_value=mock.Mock(text="Yes.", cost_usd=0.0, model="m")), \
                mock.patch.object(self.agent, "system_prompt", return_value="") as prompt:
            self.agent.chat(message)
        return prompt.call_args.args[1]

    def test_a_question_is_looked_into_and_answered_now(self) -> None:
        self.agent.work.look_into.return_value = ("Yes: imaplib fetched the body of the latest Slack email.", {})
        note = self.chat("check")
        self.agent.work.look_into.assert_called_once()
        self.assertIn("imaplib fetched the body", note)
        #-- no task
        self.assertFalse([c for c in self.agent.platform.call.call_args_list if c.args[:2] == ("POST", "/agent-runtime/tasks")])

    def test_a_look_that_didnt_finish_says_so(self) -> None:
        self.agent.work.look_into.return_value = (None, {"status": "stuck"})
        self.assertIn("stuck", self.chat("check"))

    def test_work_is_taken_on_without_reciting_its_outcomes(self) -> None:
        drafted = {"summary": "Set up the weekly digest", "outcome": ["A digest email goes out every Monday"], "context": ""}
        self.agent.platform.call.return_value = {"id": "t1", "level": "REQUEST"}
        self.agent.work.team.return_value = {"members": []}
        self.agent.work.system.return_value = ""
        with mock.patch.object(self.agent, "triage", return_value="task"), mock.patch.object(main, "complete_json", return_value=(drafted, 0.0)), \
                mock.patch.object(main, "complete", return_value=mock.Mock(text="Will do.", cost_usd=0.0, model="m")), \
                mock.patch.object(self.agent, "system_prompt", return_value="") as prompt:
            self.agent.chat({"id": "m1", "threadKey": "console:a", "dedupeKey": "d", "envelope": {}, "createdAt": int(time.time() * 1000)})
        note = prompt.call_args.args[1]
        self.assertIn("Set up the weekly digest", note)
        self.assertNotIn("Every Monday".lower(), note.lower())
        self.assertIn("Don't list the expected outcomes", note)


class TriageFallbackTest(unittest.TestCase):
    def test_no_answer_from_the_small_model_the_reply_model_decides(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.spend_usd = 0.0
        provider = Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"])
        def decide(provider, model, *args, **kwargs):
            if "haiku" in model:
                raise main.ModelError("No valid JSON after a retry: '(empty, stopped: refusal)'")
            return {"action": "task", "confidence": 0.9}, 0.0
        with mock.patch.object(main, "complete_json", side_effect=decide) as decided:
            self.assertEqual(agent.triage(provider, "Connect to Slack with this token: xoxp-1", []), "task")
        self.assertEqual([call.args[1] for call in decided.call_args_list], ["claude-haiku-5-5", "claude-sonnet-5-5"])

    def test_no_answer_at_all_is_a_reply(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.spend_usd = 0.0
        with mock.patch.object(main, "complete_json", side_effect=main.ModelError("none")):
            self.assertEqual(agent.triage(Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"]), "hi", []), "reply")


if __name__ == "__main__":
    unittest.main()
