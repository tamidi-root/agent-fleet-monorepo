"""The agent's Google Chat app (design/chat-socket-plan.md §13): Chat events from Pub/Sub as chat items, the listener
saving then acking, a redelivery dropped, failures reported, the source's threads, and a sender proven by the email Chat
gives (unverified without one)."""

import json
import os
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import gchat
from agent_runtime.chat_queue import ChatQueue
from agent_runtime.gchat_bot import GoogleChatListener, event_of, failure, gchat_item, keep, thread_key
from agent_runtime.memory import Memory
from agent_runtime.sources import GoogleChatSource, task_reference

SPACE = "spaces/AAA"
THREAD = "spaces/AAA/threads/T1"


def queue_in(test: unittest.TestCase) -> ChatQueue:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    queue = ChatQueue(os.path.join(folder.name, "chat-queue.db"))
    test.addCleanup(queue.close)
    return queue


def event(text: str = "can you look?", space_type: str = "SPACE", name: str = "spaces/AAA/messages/M1", email: str = "ann@acme.com",
          kind: str = "MESSAGE", **message) -> dict:
    sender = {"name": "users/123", "displayName": "Ann Tran", "type": "HUMAN", **({"email": email} if email else {})}
    space = {"name": SPACE, "spaceType": space_type, **({"displayName": "Release team"} if space_type == "SPACE" else {})}
    return {"type": kind, "eventTime": "2026-12-10T10:00:00Z", "space": space, "user": sender,
            "message": {"name": name, "sender": sender, "createTime": "2026-12-10T10:00:00.5Z", "text": f"@Lisa {text}", "argumentText": f" {text}",
                        "thread": {"name": THREAD}, "space": space,
                        "annotations": [{"type": "USER_MENTION", "userMention": {"user": {"name": "users/999", "displayName": "Lisa", "type": "BOT"}}}],
                        **message}}


class PubSubMessage:
    def __init__(self, data: bytes) -> None:
        self.data, self.acked, self.nacked = data, False, False

    def ack(self) -> None:
        self.acked = True

    def nack(self) -> None:
        self.nacked = True


class ItemTest(unittest.TestCase):
    def test_a_mention_in_a_space_and_a_direct_message(self) -> None:
        item = gchat_item(event(), "app1")
        place = item["place"]
        self.assertEqual((item["provider"], item["text"], item["at"]), ("gchat", "can you look?", 1_796_896_800_500))
        self.assertEqual((place["spaceType"], place["thread"], place["userEmail"], place["spaceTitle"]), ("SPACE", THREAD, "ann@acme.com", "Release team"))
        self.assertEqual(thread_key(place), "gc:AAA:T1")
        direct = gchat_item(event(space_type="DIRECT_MESSAGE"), "app1")
        self.assertEqual(thread_key(direct["place"]), "gc:AAA")
        self.assertNotIn("spaceTitle", direct["place"])

    def test_other_apps_and_other_events_are_left(self) -> None:
        bot = event()
        bot["message"]["sender"] = {"name": "users/5", "type": "BOT"}
        self.assertIsNone(gchat_item(bot, "app1"))
        self.assertIsNone(gchat_item({"type": "REMOVED_FROM_SPACE", "space": {"name": SPACE}}, "app1"))
        self.assertIsNone(gchat_item({"type": "CARD_CLICKED", **{k: v for k, v in event().items() if k != "type"}}, "app1"))
        #-- added by a mention: the mention is a message to answer
        self.assertIsNotNone(gchat_item(event(kind="ADDED_TO_SPACE"), "app1"))

    def test_files_and_an_add_on_event(self) -> None:
        item = gchat_item(event(attachment=[
            {"contentName": "spec.pdf", "contentType": "application/pdf", "attachmentDataRef": {"resourceName": "R1"}},
            {"contentName": "plan.doc", "driveDataRef": {"driveFileId": "D1"}},
        ]), "app1")
        self.assertEqual(item["files"], ["spec.pdf", "plan.doc"])
        self.assertEqual(item["fileRefs"], [{"name": "spec.pdf", "type": "application/pdf", "size": 0, "resource": "R1"}])
        classic = event()
        add_on = {"chat": {"user": classic["user"], "messagePayload": {"space": classic["space"], "message": classic["message"]}}}
        self.assertEqual(gchat_item(event_of(json.dumps(add_on).encode()), "app1"), gchat_item(classic, "app1"))


class ListenerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)
        self.report, self.arrived = mock.Mock(), threading.Event()
        secret = {"subscription": "projects/acme-agent-1/subscriptions/agent-chat-pull", "serviceAccountKey": "{}"}
        self.listener = GoogleChatListener("app1", secret, self.queue, self.report, self.arrived, lambda _: None, subscribe=mock.Mock())

    def test_saved_then_acked_and_a_redelivery_is_dropped(self) -> None:
        first = PubSubMessage(json.dumps(event()).encode())
        self.listener.received(first)
        self.assertTrue(first.acked and self.arrived.is_set())
        self.report.assert_called_with("CONNECTED", None, "Lisa", "acme-agent-1")
        self.arrived.clear()
        again = PubSubMessage(json.dumps(event()).encode())
        self.listener.received(again)
        self.assertTrue(again.acked)
        self.assertFalse(self.arrived.is_set())
        self.assertTrue(self.queue.seen("app1", "spaces/AAA/messages/M1"))

    def test_not_saved_is_nacked_and_garbage_is_dropped(self) -> None:
        with mock.patch("agent_runtime.gchat_bot.keep", side_effect=OSError("disk full")):
            failed = PubSubMessage(json.dumps(event()).encode())
            self.listener.received(failed)
        self.assertTrue(failed.nacked and not failed.acked)
        garbage = PubSubMessage(b"not json")
        self.listener.received(garbage)
        self.assertTrue(garbage.acked)

    def test_a_stream_that_runs_is_connected_and_a_refused_one_says_why(self) -> None:
        running = mock.Mock()

        def result(timeout=None):
            if timeout:
                raise TimeoutError
            self.listener.stopped.set()

        running.result.side_effect = result
        self.listener.subscribe = mock.Mock(return_value=running)
        self.listener.run()
        self.report.assert_called_with("CONNECTED", None, "", "acme-agent-1")

        PermissionDenied = type("PermissionDenied", (Exception,), {})
        NotFound = type("NotFound", (Exception,), {})
        self.assertEqual(failure(PermissionDenied()), "no access to the subscription")
        self.assertEqual(failure(NotFound()), "subscription not found")
        self.assertEqual(failure(gchat.GoogleChatError("token")), "key revoked")
        self.assertEqual(failure(ConnectionError()), "")


class ClientTest(unittest.TestCase):
    def test_a_long_message_goes_in_parts_in_one_thread(self) -> None:
        auth = SimpleNamespace(token=lambda: "t")
        calls = []

        def answer(request, timeout):
            calls.append((request.full_url, json.loads(request.data)))
            return {"name": f"spaces/AAA/messages/{len(calls)}", "thread": {"name": THREAD}}

        with mock.patch("agent_runtime.gchat._answer", side_effect=answer):
            sent = gchat.send(auth, SPACE, "a" * 3000 + "\n" + "b" * 3000)
        self.assertEqual(sent, ("spaces/AAA/messages/2", THREAD))
        self.assertNotIn("thread", calls[0][1])
        self.assertTrue(calls[1][0].endswith("messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD"))
        self.assertEqual(calls[1][1]["thread"], {"name": THREAD})
        with self.assertRaises(ValueError):
            gchat.send(auth, "AAA", "hi")


class SourceTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.memory = Memory(os.path.join(folder.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        self.queue = queue_in(self)
        channels = mock.Mock(queue=self.queue)
        channels.get.return_value = SimpleNamespace(ref="app1")
        self.agent = SimpleNamespace(memory=self.memory, channels=channels, log=lambda _: None, config={"agentId": "a1"})
        self.source = GoogleChatSource(self.agent)

    def incoming(self, **change):
        item = gchat_item(event(**change), "app1")
        return self.source.incoming({**item, "id": "app1:" + item["place"]["messageId"]})

    def test_threads_and_where(self) -> None:
        asked = self.incoming()
        self.assertEqual((asked.thread, asked.reply_to, asked.group, asked.mentions_me), ("gc:AAA:T1", None, True, True))
        self.assertEqual(self.source.where(asked), "the Google Chat space Release team")
        reply = self.incoming(name="spaces/AAA/messages/M2", threadReply=True)
        self.assertEqual(reply.reply_to, "gc:AAA:T1")
        where = self.source.reach(asked)
        self.assertEqual(where, {"space": SPACE, "thread": THREAD, "rootId": "spaces/AAA/messages/M1", "connector": "app1"})
        self.assertEqual(self.source.thread_of(where), "gc:AAA:T1")
        self.assertIn("gc:AAA:T1", task_reference({"id": "t1", "googleChatThread": where}))
        direct = self.incoming(space_type="DIRECT_MESSAGE")
        self.assertEqual((direct.thread, direct.group, self.source.where(direct)), ("gc:AAA", False, "a direct message on Google Chat"))
        self.assertEqual(self.source.thread_of(self.source.reach(direct)), "gc:AAA")

    def test_bound_to_the_email_chat_gives_and_unverified_without_one(self) -> None:
        #-- as on Slack: the email binds the account; it verifies them once the tenant owner trusts the channel
        proven = self.source.prove(self.incoming())
        self.assertEqual((proven.email, proven.how), ("ann@acme.com", "channel"))
        guest = self.incoming(email="")
        guest.account = "users/456"
        self.assertEqual(self.source.prove(guest).trust, "unverified")

    def test_said_in_the_thread_and_in_a_direct_message(self) -> None:
        with mock.patch("agent_runtime.gchat.send", return_value=("m", THREAD)) as send:
            self.source.say(self.incoming(), "on it")
            self.source.say(self.incoming(space_type="DIRECT_MESSAGE"), "on it")
        self.assertEqual(send.call_args_list[0].args[1:], (SPACE, "on it", THREAD, None))
        self.assertEqual(send.call_args_list[1].args[1:], (SPACE, "on it", None, None))

    def test_a_new_message_in_a_space_and_a_thread_on_it_goes_on_with_the_conversation(self) -> None:
        asked = self.incoming()
        with mock.patch("agent_runtime.gchat.send", return_value=("spaces/AAA/messages/9", "spaces/AAA/threads/new")) as send:
            self.source.say(asked, "Yes.", threaded=False)
        self.assertEqual(send.call_args.args[1:], (SPACE, "Yes.", None, None))
        later = self.incoming(name="spaces/AAA/messages/M2", thread={"name": "spaces/AAA/threads/new"}, threadReply=True)
        self.assertEqual(later.thread, asked.thread)


if __name__ == "__main__":
    unittest.main()
