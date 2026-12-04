import threading
import unittest
from unittest import mock

from agent_runtime import main
from agent_runtime.llm import ModelError, Provider
from agent_runtime.tasks import chat_task_ref


def queued(id: str, provider: str = "lark") -> dict:
    place = {"chatId": "oc_dm", "chatType": "p2p", "messageId": id, "user": "ou_anna"} if provider == "lark" else {"channel": "C1", "channelType": "channel", "ts": id, "user": "U9"}
    return {"id": id, "provider": provider, "connector": "c1", "at": 1, "place": place, "account": "me", "mentions": [], "text": "can you check the release?"}


class ChatHandlingTest(unittest.TestCase):
    """Messages the machine's chat watch kept for the agent (fleet-host): answered one at a time, then done."""

    def setUp(self) -> None:
        self.agent = main.Agent.__new__(main.Agent)
        self.agent.chat_told = [{"provider": "lark"}]
        self.agent.keys = mock.Mock()
        self.agent.extract = mock.Mock()
        self.agent.work = mock.Mock(running=None, thread_lock=threading.Lock(), thread_taken=set(), thread_waiting={})

    def test_answered_messages_are_done_and_failures_counted(self) -> None:
        self.agent.keys.chat_messages.return_value = [queued("om_1"), queued("1.2", "slack"), queued("om_3")]
        self.agent.keys.chat_failed.return_value = 1
        exchange = ("said", "answered", [], "lark:om_1", "LARK MEMBER")

        def lark_chat(item):
            if item["id"] == "om_3":
                raise ModelError("overloaded")
            return exchange

        self.agent.lark_chat = lark_chat
        self.agent.slack_chat = mock.Mock(return_value=None)
        self.agent.handle_chat()
        self.assertEqual([call.args[0] for call in self.agent.keys.chat_done.call_args_list], ["om_1", "1.2"])
        self.agent.keys.chat_failed.assert_called_once_with("om_3")
        self.agent.slack_chat.assert_called_once()
        self.agent.extract.assert_called_once_with(*exchange)

    def test_nothing_is_asked_before_the_accounts_are_told(self) -> None:
        self.agent.chat_told = None
        self.agent.handle_chat()
        self.agent.keys.chat_messages.assert_not_called()

    def test_a_task_from_chat_carries_its_thread_and_connector_not_a_platform_message(self) -> None:
        agent = self.agent
        agent.config = {"tenantId": "t", "agentId": "steve"}
        agent.spend_usd = 0.0
        agent.work = mock.Mock()
        agent.work.team.return_value = {"members": [{"id": "steve", "manages": ["p1"]}]}
        agent.memory = mock.Mock(meta=mock.Mock(return_value=None))
        agent.work.project_named.return_value = "p1"
        agent.platform = mock.Mock()
        agent.platform.call.return_value = {"id": "task-1", "level": "L1"}
        drafted = {"summary": "Check the release", "outcome": ["The release notes are checked"], "context": "", "deadline_days": None}
        asked = {"slackThread": {"channel": "C1", "threadTs": "1.2", "connector": "c1"}, "ref": chat_task_ref("steve", "slack:c1:C1:1.2")}
        with mock.patch.object(main, "complete_json", return_value=(drafted, 0.0)):
            note = agent.record_task(Provider("ANTHROPIC", ["claude-sonnet-5-5"]), asked, "can you check the release?", "a colleague on Slack")
        body = agent.platform.call.call_args.args[2]
        self.assertEqual(body["slackThread"], {"channel": "C1", "threadTs": "1.2", "connector": "c1"})
        self.assertEqual(body["ref"], chat_task_ref("steve", "slack:c1:C1:1.2"))
        self.assertNotIn("fromMessageId", body)
        self.assertNotIn("larkThread", body)
        self.assertIn("report back in this thread", note)
        #-- the channel's next messages are about the project the task was for
        agent.memory.set_meta.assert_called_with("chat_projects", '{"slack:C1": "p1"}')

    def test_the_same_message_makes_the_same_task(self) -> None:
        self.assertEqual(chat_task_ref("a", "m1"), chat_task_ref("a", "m1"))
        self.assertNotEqual(chat_task_ref("a", "m1"), chat_task_ref("a", "m2"))
        self.assertRegex(chat_task_ref("a", "m1"), r"^[A-Za-z0-9_-]{16,32}$")


class QuietTest(unittest.TestCase):
    """A Slack or Lark message that needs no answer (people talking among themselves, a thanks): read, not answered."""

    def agent(self) -> main.Agent:
        agent = main.Agent.__new__(main.Agent)
        agent.config = {"tenantId": "t", "agentId": "steve", "role": "PROJECT_MANAGER", "name": "Steve"}
        agent.spend_usd = 0.0
        agent.memory = mock.Mock(history=mock.Mock(return_value=[]), working_set=mock.Mock(return_value=[]), meta=mock.Mock(return_value=None))
        agent.knowledge = mock.Mock(projects=[])
        agent.connectors = mock.Mock(slack=mock.Mock(return_value=("slack", "xoxp-1")), offered=[])
        agent.provider = mock.Mock(return_value=Provider("ANTHROPIC", ["claude-sonnet-5-5", "claude-haiku-5-5"]))
        agent.agent_emails, agent.agent_emails_at = set(), 1e18
        return agent

    def slack_item(self) -> dict:
        return {"id": "slack:c1:C1:1.3", "provider": "slack", "connector": "c1", "account": "UA", "mentions": [], "text": "and the tests pass",
                "place": {"channel": "C1", "channelType": "channel", "ts": "1.3", "threadTs": "1.1", "user": "U9"}}

    def test_nothing_to_answer_is_remembered_and_not_answered(self) -> None:
        agent = self.agent()
        with mock.patch.object(main.slack, "user_email", return_value="anna@acme.test"), mock.patch.object(main.slack, "post") as post, \
                mock.patch.object(main.identity, "resolve", return_value=mock.Mock(owner=False, email="anna@acme.test", trust="KNOWN")), \
                mock.patch.object(main.identity, "answer_challenge", return_value=None), \
                mock.patch.object(main, "complete_json", return_value=({"action": "none", "confidence": 0.9}, 0.0)) as decided, \
                mock.patch.object(main, "complete") as reply:
            self.assertIsNone(agent.slack_chat(self.slack_item()))
        post.assert_not_called()
        reply.assert_not_called()
        self.assertIn('"none"', decided.call_args.args[3])
        self.assertEqual(agent.memory.digest.call_args.args, ("slack:C1:1.1", "user", "<@U9>: and the tests pass"))
        self.assertIn("anna@acme.test", agent.memory.digest.call_args.kwargs["sender"])

    def test_unsure_is_answered(self) -> None:
        agent = self.agent()
        with mock.patch.object(main, "complete_json", return_value=({"action": "none", "confidence": 0.5}, 0.0)):
            self.assertEqual(agent.triage(Provider("ANTHROPIC", ["claude-haiku-5-5"]), "hm", [], quiet=True), "reply")
        with mock.patch.object(main, "complete_json", return_value=({"action": "none", "confidence": 0.9}, 0.0)) as decided:
            #-- the owner's console chat is always answered: no "none" offered
            self.assertEqual(agent.triage(Provider("ANTHROPIC", ["claude-haiku-5-5"]), "thanks", []), "reply")
        self.assertNotIn('"none"', decided.call_args.args[3])


class RegisterTest(unittest.TestCase):
    def test_told_when_changed_and_every_few_minutes(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.chat_told, agent.chat_told_at = None, 0.0
        agent.keys = mock.Mock()
        accounts = [{"provider": "slack", "connector": "c1", "workspace": "T1", "user": "U1", "token": "xoxp-1"}]
        agent.connectors = mock.Mock(chat_accounts=lambda: accounts)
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


class ConsoleBesideTaskTest(unittest.TestCase):
    """The owner's console chat while a task from elsewhere runs: answered beside it, once, not after the task ends."""

    def agent(self, running: dict | None) -> main.Agent:
        agent = main.Agent.__new__(main.Agent)
        agent.config = {"tenantId": "t", "agentId": "lisa"}
        agent.task_started_at = 1000
        agent.extract = mock.Mock()
        agent.work = mock.Mock(running=running, asking=False, chat_seen_at=0, answered=set())
        agent.work.owner_replies.return_value = [
            {"id": "m0", "threadKey": "console:lisa", "fromUserId": "u", "createdAt": 900},
            {"id": "m1", "threadKey": "console:lisa", "fromUserId": "u", "createdAt": 2000},
        ]
        agent.chat = mock.Mock(return_value=("said", "answer", [], "chat:m1", "OWNER"))
        return agent

    def test_answered_beside_a_task_from_slack_once(self) -> None:
        agent = self.agent({"id": "task-1", "slackThread": {"channel": "C1"}})
        agent.handle_console_beside_task()
        agent.work.owner_replies.assert_called_once_with(1000)
        #-- the one sent before the task waits in the inbox (it is handed out after the task)
        self.assertEqual([call.args[0]["id"] for call in agent.chat.call_args_list], ["m1"])
        self.assertIn("m1", agent.work.answered)
        agent.extract.assert_called_once()
        agent.handle_console_beside_task()
        agent.chat.assert_called_once()

    def test_left_to_a_task_from_the_console_and_to_a_question_the_run_asked(self) -> None:
        agent = self.agent({"id": "task-1", "fromMessageId": "m-1"})
        agent.handle_console_beside_task()
        agent.work.owner_replies.assert_not_called()
        agent = self.agent({"id": "task-1"})
        agent.work.asking = True
        agent.handle_console_beside_task()
        agent.work.owner_replies.assert_not_called()

    def test_a_failed_answer_is_left_to_the_inbox(self) -> None:
        agent = self.agent({"id": "task-1"})
        agent.chat.side_effect = ModelError("overloaded")
        agent.handle_console_beside_task()
        self.assertNotIn("m1", agent.work.answered)


class OwnersCheckInChatTest(QuietTest):
    """The owner's quick question in Slack is looked into and answered, not recorded as a task."""

    def test_the_owners_check_is_looked_into_not_a_task(self) -> None:
        agent = self.agent()
        agent.reached = mock.Mock(return_value="")
        agent.lately = mock.Mock(return_value="")
        agent.system_prompt = mock.Mock(return_value="system")
        agent.look_into = mock.Mock(return_value="What you found: Steve hasn't answered.")
        agent.record_task = mock.Mock()
        item = {**self.slack_item(), "text": "haven't heard from Steve?"}
        owner = mock.Mock(owner=True, trusted=True, email="owner@acme.test", trust="trusted")
        with mock.patch.object(main.slack, "user_email", return_value="owner@acme.test"), mock.patch.object(main.slack, "post") as post, \
                mock.patch.object(main.identity, "resolve", return_value=owner), \
                mock.patch.object(main.identity, "answer_challenge", return_value=None), \
                mock.patch.object(main, "complete_json", return_value=({"action": "check", "confidence": 0.9}, 0.0)), \
                mock.patch.object(main, "complete", return_value=mock.Mock(text="Not yet.", cost_usd=0.0, model="m")):
            agent.slack_chat(item)
        agent.record_task.assert_not_called()
        agent.look_into.assert_called_once()
        self.assertFalse(agent.look_into.call_args.kwargs["console"])
        self.assertIn("Steve hasn't answered", agent.system_prompt.call_args.args[1])
        post.assert_called_once()

    def test_a_task_from_chat_is_written_with_the_chat(self) -> None:
        agent = self.agent()
        agent.work = mock.Mock()
        agent.work.team.return_value = {"members": []}
        agent.platform = mock.Mock()
        agent.platform.call.return_value = {"id": "task-1", "level": "L1"}
        agent.keys = mock.Mock()
        drafted = {"summary": "Send Steve the repo list", "outcome": ["Steve has the list"], "context": "", "deadline_days": None}
        history = [{"role": "user", "text": "Steve needs the prochain repo list"}]
        with mock.patch.object(main, "complete_json", return_value=(drafted, 0.0)) as written:
            agent.record_task(Provider("ANTHROPIC", ["claude-sonnet-5-5"]), {"ref": "r1"}, "send it to him", "the owner", history=history)
        self.assertIn("Steve needs the prochain repo list", written.call_args.args[3])
        self.assertIn("sees only this description", written.call_args.args[3])


class AgentsTalkingTest(unittest.TestCase):
    """Another agent's Slack or Lark message: answered in a direct conversation, capped there; in a channel only when it
    mentions this agent."""

    def agent(self) -> main.Agent:
        agent = main.Agent.__new__(main.Agent)
        agent.other_agents_emails = mock.Mock(return_value={"lisa@acme.test"})
        return agent

    def test_a_direct_message_from_an_agent_is_answered_up_to_the_cap(self) -> None:
        agent = self.agent()
        item = {"account": "US", "mentions": []}
        answered = [not agent.left_by_agent("slack", "Lisa@acme.test", item, "slack:D1", True) for _ in range(main.AGENT_REPLIES + 2)]
        self.assertEqual(answered, [True] * main.AGENT_REPLIES + [False, False])
        #-- another conversation has its own count
        self.assertFalse(agent.left_by_agent("slack", "lisa@acme.test", item, "slack:D2", True))

    def test_a_person_writing_lets_the_agents_talk_again(self) -> None:
        agent = self.agent()
        item = {"account": "US", "mentions": []}
        for _ in range(main.AGENT_REPLIES):
            agent.left_by_agent("lark", "lisa@acme.test", item, "lark:oc_dm", True)
        self.assertTrue(agent.left_by_agent("lark", "lisa@acme.test", item, "lark:oc_dm", True))
        self.assertFalse(agent.left_by_agent("lark", "owner@acme.test", item, "lark:oc_dm", True))
        self.assertFalse(agent.left_by_agent("lark", "lisa@acme.test", item, "lark:oc_dm", True))

    def test_the_count_wears_off_after_the_window(self) -> None:
        agent = self.agent()
        item = {"account": "US", "mentions": []}
        with mock.patch.object(main.time, "time", return_value=1000.0):
            for _ in range(main.AGENT_REPLIES):
                agent.left_by_agent("slack", "lisa@acme.test", item, "slack:D1", True)
        with mock.patch.object(main.time, "time", return_value=1000.0 + main.AGENT_REPLIES_WINDOW_S + 1):
            self.assertFalse(agent.left_by_agent("slack", "lisa@acme.test", item, "slack:D1", True))

    def test_in_a_channel_an_agent_is_answered_only_when_it_mentions_this_one(self) -> None:
        agent = self.agent()
        self.assertTrue(agent.left_by_agent("slack", "lisa@acme.test", {"account": "US", "mentions": []}, "slack:C1", False))
        self.assertFalse(agent.left_by_agent("slack", "lisa@acme.test", {"account": "US", "mentions": ["US"]}, "slack:C1", False))
