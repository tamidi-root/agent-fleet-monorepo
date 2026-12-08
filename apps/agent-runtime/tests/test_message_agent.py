"""message_agent (tasks.py): any agent writes to any teammate agent over the internal channel, from a turn or a run; a
reply to what a run started reaches that run."""

import unittest
from unittest import mock

from agent_runtime import identity
from agent_runtime.platform import PlatformError
from agent_runtime.routing import Router
from agent_runtime.sources import Incoming
from agent_runtime.tasks import TaskLoop

TEAM = [
    {"id": "sec", "name": "Lisa", "role": "SECRETARY"},
    {"id": "pm", "name": "Nathan", "role": "PROJECT_MANAGER", "manages": ["p1"]},
    {"id": "eng", "name": "Peter", "role": "ENGINEER", "projectIds": ["p1"]},
]


def loop(me: str) -> TaskLoop:
    work = TaskLoop.__new__(TaskLoop)
    work.agent = mock.Mock()
    work.agent.config = {"tenantId": "t", "agentId": me, "name": next(m["name"] for m in TEAM if m["id"] == me),
                         "projects": [{"id": "p1", "name": "Billing"}, {"id": "p2", "name": "Shop"}]}
    work.log = lambda _: None
    work.memory = mock.Mock()
    work.team = lambda: {"members": TEAM}
    work.send = mock.Mock()
    work.talks = []
    work.running = None
    return work


class MessageAgentTest(unittest.TestCase):
    def test_the_secretary_writes_to_the_pm_from_a_chat(self) -> None:
        work = loop("sec")
        said = work.message_agent_helper({"id": "turn-1"}).run({"to": "nathan", "text": "U0883FQ3EM6 on Slack is the tenant owner."})
        self.assertTrue(said.startswith("Sent to Nathan."))
        to, text, thread = work.send.call_args.args
        self.assertEqual((to, text, work.send.call_args.kwargs["kind"], work.send.call_args.kwargs["project_id"]),
                         ("pm", "U0883FQ3EM6 on Slack is the tenant owner.", "note", None))
        self.assertTrue(thread.startswith("talk:"))
        #-- kept under its thread: the turn that answers Nathan's reply sees what was asked
        self.assertEqual(work.memory.digest.call_args.args[:3], (thread, "assistant", "U0883FQ3EM6 on Slack is the tenant owner."))
        #-- a turn's message isn't tied to any run
        self.assertEqual(work.talks, [])

    def test_an_unknown_or_missing_teammate_is_said_with_who_there_is(self) -> None:
        work = loop("sec")
        said = work.message_agent_helper({"id": "turn-1"}).run({"to": "Bob", "text": "hi"})
        self.assertIn("no teammate agent is called Bob", said)
        self.assertIn("Nathan (project manager)", said)
        self.assertNotIn("Lisa", said)
        self.assertIn("write the message", work.message_agent_helper({"id": "turn-1"}).run({"to": "Nathan", "text": " "}))
        work.send.assert_not_called()

    def test_a_projects_work_writes_about_that_project_only(self) -> None:
        work = loop("pm")
        helper = work.message_agent_helper({"id": "t1", "projectId": "p1"}, run=True)
        self.assertIn("about Billing only", helper.run({"to": "Peter", "text": "hi", "project": "Shop"}))
        self.assertIn("isn't one of your projects", helper.run({"to": "Peter", "text": "hi", "project": "Moon"}))
        work.send.assert_not_called()
        helper.run({"to": "Peter", "text": "Is the deploy done?"})
        self.assertEqual(work.send.call_args.kwargs["project_id"], "p1")

    def test_the_platforms_refusal_is_said(self) -> None:
        work = loop("pm")
        work.send.side_effect = PlatformError(400, "BAD_USER_INPUT", "Name the project: you and Peter work together on a project")
        said = work.message_agent_helper({"id": "turn-1"}).run({"to": "Peter", "text": "hi"})
        self.assertIn("Not sent", said)
        self.assertIn("Name the project", said)
        work.memory.digest.assert_not_called()

    def test_a_reply_to_what_a_run_started_reaches_the_run(self) -> None:
        work = loop("eng")
        task = {"id": "t1", "projectId": "p1", "createdByAgentId": "pm"}
        work.running = task
        work.summary_of = lambda _: "Fix the invoice export"
        work.task_refs = lambda _: {"task:t1"}
        work.asks = lambda: []
        work.reviews = lambda: []
        work.message_agent_helper(task, run=True).run({"to": "Lisa", "text": "Which mailbox gets the invoices?"})
        thread = work.send.call_args.args[2]
        self.assertIn(thread, work.watching())
        router = Router(mock.Mock(), work.work_sessions, log=lambda _: None)
        reply = Incoming(id="r1", provider="agent", place=f"internal:{thread}", thread=thread, text="billing@", sent_at=0, account="sec",
                         reply_to=thread, mentions_me=True, sender=identity.Sender("agent", "", "sec", "trusted", how="platform"))
        route = router.route(reply)
        self.assertEqual((route.kind, route.session.target), ("work", {"task": "t1"}))
        #-- once the task is over, the reply is a conversation of its own
        work.running = None
        self.assertEqual(router.route(reply).kind, "chat")


if __name__ == "__main__":
    unittest.main()
