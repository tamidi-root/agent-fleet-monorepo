"""message_agent (tasks.py): any agent writes to any teammate agent over the internal channel, from a turn or a run; a
reply to what a run started reaches that run."""

import os
import tempfile
import unittest
from unittest import mock

from agent_runtime import identity
from agent_runtime.asked_for import AskedFor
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
        self.assertIn("write the message, or attach a file", work.message_agent_helper({"id": "turn-1"}).run({"to": "Nathan", "text": " "}))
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
        reply = Incoming(id="r1", provider="internal", place=f"internal:{thread}", thread=thread, text="billing@", sent_at=0, account="sec",
                         reply_to=thread, mentions_me=True, sender=identity.Sender("agent", "", "sec", "trusted", how="platform"))
        route = router.route(reply)
        self.assertEqual((route.kind, route.session.target), ("work", {"task": "t1"}))
        #-- once the task is over, the reply is a conversation of its own
        work.running = None
        self.assertEqual(router.route(reply).kind, "chat")


    def test_asked_for_someone_the_thread_keeps_whom_and_may_be_continued(self) -> None:
        work = loop("sec")
        store = {}
        work.memory.meta.side_effect = lambda key, default=None: store.get(key, default)
        work.memory.set_meta.side_effect = lambda key, value: store.__setitem__(key, value)
        asker = {"origin": {"provider": "internal", "console": "console:sec"}, "ask": "m1", "asker": "the owner", "where": "the console chat"}
        said = work.message_agent_helper({"id": "turn-1"}, asked_for=lambda: asker).run({"to": "Nathan", "text": "What is Thong's name?"})
        thread = work.send.call_args.args[2]
        self.assertIn("goes to the owner, in the console chat", said)
        kept = AskedFor(work.memory).of(thread)
        self.assertEqual((kept["to"], kept["name"], kept["said"], kept["origin"]), ("pm", "Nathan", "What is Thong's name?", asker["origin"]))
        #-- answering what Nathan asked back, on the same thread: still for the owner
        said = work.message_agent_helper({"id": "turn-2"}, asked_for=lambda: None).run({"to": "Nathan", "text": "His full name.", "thread": thread})
        self.assertEqual(work.send.call_args.args[2], thread)
        self.assertIn("goes to the owner", said)
        #-- only a thread kept with that teammate
        self.assertIn("isn't a conversation you have with Peter", work.message_agent_helper({"id": "turn-2"}).run({"to": "Peter", "text": "hi", "thread": thread}))
        self.assertEqual(work.send.call_count, 2)

if __name__ == "__main__":
    unittest.main()


class MessageAgentFilesTest(unittest.TestCase):
    """Files are attachments on the internal channel, and a message may be only files (docs/internal-channel-plan.md §3)."""

    def setUp(self) -> None:
        self.folder = tempfile.mkdtemp()
        with open(os.path.join(self.folder, "spec.md"), "w", encoding="utf-8") as handle:
            handle.write("# Traceability\n")
        self.work = loop("eng")
        self.work.upload_file_for_chat = mock.Mock(side_effect=lambda path: {"name": os.path.basename(path), "type": "text/markdown", "size": 16,
                                                                             "objectKey": "chat/abc", "key": "k", "nonce": "n"})

    def test_a_file_only_message_is_sent_as_an_attachment(self) -> None:
        said = self.work.message_agent_helper({"id": "t1", "projectId": "p1"}, run=True, root=self.folder).run({"to": "Nathan", "files": ["spec.md"]})
        self.assertTrue(said.startswith("Sent to Nathan."))
        self.work.upload_file_for_chat.assert_called_once_with(os.path.realpath(os.path.join(self.folder, "spec.md")))
        to, text, _ = self.work.send.call_args.args
        self.assertEqual((to, text), ("pm", ""))
        self.assertEqual([file["objectKey"] for file in self.work.send.call_args.kwargs["files"]], ["chat/abc"])
        self.assertEqual(self.work.memory.digest.call_args.args[2], "[attached spec.md]")

    def test_only_files_in_the_working_folder_go(self) -> None:
        helper = self.work.message_agent_helper({"id": "t1", "projectId": "p1"}, run=True, root=self.folder)
        for name in ("../../etc/passwd", "/fleet/secrets/token", "missing.md"):
            self.assertIn("isn't a file in your working folder", helper.run({"to": "Nathan", "files": [name]}))
        self.assertIn("no working folder", self.work.message_agent_helper({"id": "turn-1"}).run({"to": "Nathan", "files": ["spec.md"]}))
        self.assertIn("at most 10 files", helper.run({"to": "Nathan", "files": ["spec.md"] * 11}))
        self.work.upload_file_for_chat.assert_not_called()
        self.work.send.assert_not_called()


class SendFileKeysTest(unittest.TestCase):
    def test_the_file_keys_go_in_the_clear_beside_the_sealed_message(self) -> None:
        work = loop("eng")
        del work.send
        work.seal = mock.Mock(return_value={"sealed": 1})
        work.platform = mock.Mock()
        work.send("pm", "", "talk:1", files=[{"name": "spec.md", "objectKey": "chat/abc", "key": "k", "nonce": "n"}], project_id="p1")
        body = work.platform.call.call_args.args[2]
        self.assertEqual((body["fileKeys"], body["envelope"]), (["chat/abc"], {"sealed": 1}))
        self.assertEqual(work.seal.call_args.args[0]["files"][0]["key"], "k")


class FilesAcrossFoldersTest(unittest.TestCase):
    """Nathan downloaded the TXNG spec in his Telegram chat's folder, then sent Linh and Khoa its path: they are on other
    computers and couldn't open it, and his own turns answering them couldn't attach it (another folder)."""

    def setUp(self) -> None:
        self.state = os.path.realpath(tempfile.mkdtemp())
        self.chat = os.path.join(self.state, "work", "threads", "c89c80b059e7ea98")
        os.makedirs(os.path.join(self.chat, "txng-spec"))
        self.zip = os.path.join(self.chat, "txng-spec-full.zip")
        with open(self.zip, "wb") as handle:
            handle.write(b"PK")
        self.turn = os.path.join(self.state, "turns", "talk-linh")
        os.makedirs(self.turn)
        self.work = loop("pm")
        self.work.state_dir = self.state
        self.work.upload_file_for_chat = mock.Mock(side_effect=lambda path: {"name": os.path.basename(path), "objectKey": "chat/zip"})

    def test_a_path_on_this_computer_is_not_sent_as_text(self) -> None:
        helper = self.work.message_agent_helper({"id": "turn-1", "projectId": "p1"}, root=self.turn, wide=True)
        said = helper.run({"to": "Peter", "text": f"The spec is at {self.chat}/txng-spec/ (and the zip {self.zip})."})
        self.assertIn("is a path on your computer", said)
        self.assertIn("Attach the files themselves", said)
        self.work.send.assert_not_called()

    def test_a_file_in_another_working_folder_is_attached_by_its_full_path(self) -> None:
        helper = self.work.message_agent_helper({"id": "turn-1", "projectId": "p1"}, root=self.turn, wide=True)
        said = helper.run({"to": "Peter", "text": "The TXNG spec, attached.", "files": [self.zip]})
        self.assertTrue(said.startswith("Sent to Peter."), said)
        self.work.upload_file_for_chat.assert_called_once_with(self.zip)
        #-- naming the path of a file that is attached is fine
        said = helper.run({"to": "Peter", "text": f"Attached: {self.zip}", "files": [self.zip]})
        self.assertTrue(said.startswith("Sent to Peter."), said)

    def test_a_look_ups_only_turn_keeps_to_its_own_folder(self) -> None:
        helper = self.work.message_agent_helper({"id": "turn-1", "projectId": "p1"}, root=self.turn)
        self.assertIn("isn't a file in your working folder", helper.run({"to": "Peter", "files": [self.zip]}))
        #-- and never outside the agent's own folders, however wide
        secret = os.path.join(self.state, "secrets", "token")
        os.makedirs(os.path.dirname(secret))
        open(secret, "w").close()
        wide = self.work.message_agent_helper({"id": "turn-1", "projectId": "p1"}, root=self.turn, wide=True)
        self.assertIn("isn't a file in your working folder", wide.run({"to": "Peter", "files": [secret]}))
        self.work.upload_file_for_chat.assert_not_called()

    def test_read_file_reads_another_working_folder_only_when_wide(self) -> None:
        notes = os.path.join(self.chat, "qa.txt")
        with open(notes, "w", encoding="utf-8") as handle:
            handle.write("TXNG Q&A")
        self.assertIn("No file", self.work.file_helper(self.turn).run({"path": notes}))
        self.assertIn("TXNG Q&A", self.work.file_helper(self.turn, wide=True).run({"path": notes}))
