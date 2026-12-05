import unittest
from unittest import mock

from agent_runtime import main


class RegisterTest(unittest.TestCase):
    def test_told_when_changed_and_every_few_minutes(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.chat_told, agent.chat_told_at = None, 0.0
        agent.keys = mock.Mock()
        #-- the mailbox only: Slack and Lark are the agent's own apps, listened to in the runtime (channels.py)
        agent.mail_account = lambda: [{"provider": "email", "connector": "mailbox", "user": "lisa@tamidi.com"}]
        clock = [1000.0]
        with mock.patch.object(main.time, "time", side_effect=lambda: clock[0]):
            agent.register_chat()
            agent.register_chat()
            clock[0] += main.CHAT_TELL_EVERY_S + 1
            agent.register_chat()
        self.assertEqual(agent.keys.chat_accounts.call_count, 2)


if __name__ == "__main__":
    unittest.main()


class TaskNoteTest(unittest.TestCase):
    """A console message written from a task: the reply is given that task, and a review isn't taken as new work."""

    def setUp(self) -> None:
        self.agent = main.Agent.__new__(main.Agent)
        self.agent.work = mock.Mock()
        self.agent.work.detail.return_value = {"task": {"id": "t1", "status": "REVIEW"}, "events": []}
        self.agent.work.content.return_value = {"summary": "Connect the Slack connector", "outcome": ["Steve is connected"], "context": ""}
        self.agent.work.last_event.return_value = (None, {"verdict": "REOPEN", "feedback": "the token was wrong"})

    def test_a_question_about_a_task_gets_the_task_and_its_last_review(self) -> None:
        note = self.agent.task_note({"id": "t1"})
        self.assertIn("Connect the Slack connector", note)
        self.assertIn("Status: REVIEW", note)
        self.assertIn("the token was wrong", note)

    def test_a_review_is_acknowledged_not_recorded_again(self) -> None:
        note = self.agent.task_note({"id": "t1", "review": "REOPEN"})
        self.assertIn("reopened it", note)
        self.assertIn("don't record a new task", note)

    def test_a_task_it_cannot_read_is_asked_about(self) -> None:
        self.agent.work.detail.side_effect = main.PlatformError(404, "NOT_FOUND", "Task not found")
        self.assertIn("ask which task", self.agent.task_note({"id": "gone"}))


class ChatProjectTest(unittest.TestCase):
    """design/multi-project-plan.md §4: which project a chat message is about."""

    def agent(self, role: str = "PROJECT_MANAGER", projects: tuple = ("Shopfront", "Billing")) -> "main.Agent":
        agent = main.Agent.__new__(main.Agent)
        agent.config = {"tenantId": "t", "agentId": "steve", "role": role}
        agent.knowledge = mock.Mock(projects=[{"id": name.lower(), "name": name} for name in projects])
        agent.memory = mock.Mock(meta=mock.Mock(return_value='{"slack:C9": "billing"}'))
        agent.connectors = mock.Mock(offered=[mock.Mock(id="lark-1", projects=[{"projectId": "shopfront"}])])
        agent.work = mock.Mock()
        return agent

    def test_the_secretary_talks_company_wide(self) -> None:
        self.assertIsNone(self.agent("SECRETARY").chat_project("hi", []))

    def test_a_connector_on_one_project_settles_it(self) -> None:
        self.assertEqual(self.agent().chat_project("hi", [], "lark:oc1", "lark-1"), "shopfront")

    def test_a_channel_used_for_a_project_before(self) -> None:
        self.assertEqual(self.agent().chat_project("any news?", [], "slack:C9"), "billing")

    def test_a_project_named_in_the_message_or_just_before(self) -> None:
        self.assertEqual(self.agent().chat_project("how is Shopfront doing?", []), "shopfront")
        self.assertEqual(self.agent().chat_project("and the deadline?", [{"role": "user", "text": "about billing"}]), "billing")

    def test_unclear_with_two_projects_is_general_and_one_project_is_that_one(self) -> None:
        self.assertEqual(self.agent().chat_project("any news?", []), "")
        self.assertEqual(self.agent(projects=("Shopfront",)).chat_project("any news?", []), "shopfront")

