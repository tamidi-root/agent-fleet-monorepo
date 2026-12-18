"""The agent's Telegram bot (design/chat-socket-plan.md §11): the delivery rule, who may write (allowed users and
groups, §11.2a), the long poll, the app's access read before it listens, the source's threads, and a sender who shows
no email: held, asked about by name, and confirmed by their account."""

import os
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, main, telegram, wake
from agent_runtime.channels import Channels, access_context
from agent_runtime.chat_queue import ChatQueue
from agent_runtime.memory import Memory
from agent_runtime.sources import TelegramSource, task_reference
from agent_runtime.tasks import TaskLoop, described
from agent_runtime.telegram_bot import OPEN, TelegramListener, allowed, keep, telegram_item, thread_key

ME = "777"


def queue_in(test: unittest.TestCase) -> ChatQueue:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    queue = ChatQueue(os.path.join(folder.name, "chat-queue.db"))
    test.addCleanup(queue.close)
    return queue


def message(text: str = "hi", user: int = 42, chat: int = 42, chat_type: str = "private", message_id: int = 10, **extra) -> dict:
    sender = {"id": user, "is_bot": False, "first_name": "Alice", "last_name": "Nguyen", "username": "alice"}
    room = {"id": chat, "type": chat_type, **({"title": "Release team"} if chat_type != "private" else {})}
    return {"message_id": message_id, "from": sender, "chat": room, "date": 1_700_000_000, "text": text, **extra}


def mention(text: str = "@lisa_bot can you look?") -> list[dict]:
    return [{"type": "mention", "offset": 0, "length": len("@lisa_bot")}]


class DeliveryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)

    def item(self, raw: dict) -> dict | None:
        return telegram_item(raw, "app1", ME, "lisa_bot", self.queue)

    def test_a_direct_message_a_mention_and_a_reply_in_its_chain(self) -> None:
        direct = self.item(message())
        self.assertEqual((direct["place"]["chatType"], direct["place"]["userName"], direct["place"]["userHandle"]), ("private", "Alice Nguyen", "@alice"))
        self.assertEqual(thread_key(direct["place"]), "tg:42")
        #-- a group message that is not for the bot is left
        self.assertIsNone(self.item(message("hello all", chat=-1001, chat_type="supergroup")))
        asked = self.item(message("@lisa_bot can you look?", chat=-1001, chat_type="supergroup", entities=mention()))
        self.assertEqual((asked["mentions"], asked["place"]["chatTitle"]), ([ME], "Release team"))
        self.assertEqual(thread_key(asked["place"]), "tg:-1001:10")
        self.assertTrue(keep(self.queue, asked))
        #-- a reply to it, with no mention, is in its chain; a reply to that reply finds the chain's start
        reply = self.item(message("and this", chat=-1001, chat_type="supergroup", message_id=11, reply_to_message={"message_id": 10}))
        self.assertEqual((reply["place"]["rootId"], thread_key(reply["place"])), ("10", "tg:-1001:10"))
        keep(self.queue, reply)
        deeper = self.item(message("more", chat=-1001, chat_type="supergroup", message_id=12, reply_to_message={"message_id": 11}))
        self.assertEqual(thread_key(deeper["place"]), "tg:-1001:10")

    def test_a_reply_to_the_bot_and_a_forum_topic(self) -> None:
        to_bot = self.item(message("thanks", chat=-1001, chat_type="supergroup", message_id=20, reply_to_message={"message_id": 5, "from": {"id": int(ME)}}))
        self.assertEqual(to_bot["mentions"], [ME])
        topic = self.item(message("@lisa_bot status?", chat=-1001, chat_type="supergroup", message_id=30, entities=mention(), is_topic_message=True,
                                  message_thread_id=3))
        self.assertEqual(thread_key(topic["place"]), "tg:-1001:t3")

    def test_bots_channels_and_its_own_messages_are_left(self) -> None:
        bot = message()
        bot["from"]["is_bot"] = True
        self.assertIsNone(self.item(bot))
        self.assertIsNone(self.item(message(user=int(ME))))
        self.assertIsNone(self.item(message(chat=-1002, chat_type="channel")))


class AccessTest(unittest.TestCase):
    def test_unset_lists_allow_anyone_and_a_direct_chat_is_judged_by_the_users_list(self) -> None:
        self.assertTrue(allowed(OPEN, "42", "42", True))
        self.assertTrue(allowed(OPEN, "42", "-1001", False))
        only_groups = {"allowedUsers": [], "allowedChats": ["-1001"]}
        self.assertTrue(allowed(only_groups, "42", "42", True))
        self.assertFalse(allowed(only_groups, "42", "-1002", False))
        only_alice = {"allowedUsers": ["42"], "allowedChats": []}
        self.assertTrue(allowed(only_alice, "42", "-1009", False))
        self.assertFalse(allowed(only_alice, "43", "43", True))
        #-- not readable yet: nobody
        self.assertFalse(allowed(None, "42", "42", True))


class ListenerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)
        self.reports: list = []
        self.listener = TelegramListener("app1", "1:token", self.queue, lambda *args: self.reports.append(args), threading.Event(), lambda _: None, dict(OPEN))
        self.listener.me_id, self.listener.me_name = ME, "lisa_bot"

    def poll(self, *updates: dict) -> int:
        with mock.patch.object(telegram, "updates", return_value=list(updates)) as asked, mock.patch.object(telegram, "leave") as self.left:
            saved = self.listener.poll_once()
        self.asked = asked
        return saved

    def test_saved_then_the_offset_moves_past_it(self) -> None:
        self.assertEqual(self.poll({"update_id": 100, "message": message()}), 1)
        self.assertEqual(self.queue.cursor("app1"), 101)
        self.assertTrue(self.listener.arrived.is_set())
        self.assertEqual(self.queue.waiting(), 1)
        #-- the next poll goes on from there
        self.poll()
        self.assertEqual(self.asked.call_args.args[1], 101)

    def test_someone_not_allowed_is_dropped_and_kept_for_the_tenant_owner(self) -> None:
        self.listener.set_access({"allowedUsers": ["99"], "allowedChats": []})
        self.assertEqual(self.poll({"update_id": 1, "message": message()}), 0)
        self.assertEqual(self.queue.waiting(), 0)
        [noted] = self.listener.filtered_out()
        self.assertEqual((noted["kind"], noted["id"], noted["name"], noted["handle"]), ("user", "42", "Alice Nguyen", "@alice"))
        #-- the cursor moved on all the same: it isn't fetched again
        self.assertEqual(self.queue.cursor("app1"), 2)

    def test_a_group_not_allowed_is_dropped_and_left_once(self) -> None:
        self.listener.set_access({"allowedUsers": [], "allowedChats": ["-1001"]})
        asked = message("@lisa_bot hi", chat=-1009, chat_type="supergroup", entities=mention())
        self.poll({"update_id": 1, "message": asked}, {"update_id": 2, "message": {**asked, "message_id": 11}})
        self.left.assert_called_once_with("1:token", "-1009")
        self.assertEqual(self.queue.waiting(), 0)
        #-- added to a group that isn't allowed: it leaves
        self.listener.left.clear()
        self.poll({"update_id": 3, "my_chat_member": {"chat": {"id": -1010, "type": "supergroup", "title": "Strangers"}, "from": {"first_name": "Bob"},
                                                      "new_chat_member": {"status": "member"}}})
        self.left.assert_called_once_with("1:token", "-1010")
        self.assertEqual([entry["id"] for entry in self.listener.filtered_out()][:2], ["-1010", "-1009"])

    def test_who_may_write_changes_in_place(self) -> None:
        self.listener.set_access({"allowedUsers": ["99"], "allowedChats": []})
        self.assertEqual(self.poll({"update_id": 1, "message": message()}), 0)
        self.listener.set_access({"allowedUsers": ["42"], "allowedChats": []})
        self.assertEqual(self.poll({"update_id": 2, "message": message(message_id=11)}), 1)

    def test_nothing_is_fetched_while_who_may_write_is_not_readable(self) -> None:
        self.listener.set_access(None)
        waits = []
        self.listener.stopped.wait = lambda seconds: (waits.append(seconds), self.listener.stopped.set())[1]
        with mock.patch.object(telegram, "updates") as asked:
            self.listener.run()
        asked.assert_not_called()
        self.assertEqual(waits, [5])

    def test_a_token_used_elsewhere_or_revoked_is_reported(self) -> None:
        self.listener.stopped.wait = lambda seconds: self.listener.stopped.set()
        with mock.patch.object(telegram, "updates", side_effect=telegram.TelegramError("getUpdates: 409 Conflict", 409)):
            self.listener.run()
        self.assertEqual(self.reports[-1], ("FAILED", "token used elsewhere"))
        self.listener.stopped.clear()
        self.listener.me_id = ""
        with mock.patch.object(telegram, "delete_webhook"), mock.patch.object(telegram, "me", side_effect=telegram.TelegramError("getMe: 401", 401)):
            self.listener.run()
        self.assertEqual(self.reports[-1], ("FAILED", "token revoked"))

    def test_connected_with_the_bots_username(self) -> None:
        self.listener.me_id = ""
        self.listener.stopped.wait = lambda seconds: self.listener.stopped.set()
        with mock.patch.object(telegram, "delete_webhook"), mock.patch.object(telegram, "me", return_value={"id": 777, "username": "lisa_bot"}), \
                mock.patch.object(telegram, "updates", side_effect=lambda *a, **k: self.listener.stopped.set() or []):
            self.listener.run()
        self.assertEqual(self.reports[0], ("CONNECTED", None, "@lisa_bot", ""))

    def test_privacy_mode_on_is_logged(self) -> None:
        """With privacy mode on, Telegram never gives the bot a plain @mention in a group: the tenant owner turns it off."""
        logged = []
        self.listener.log, self.listener.me_id = logged.append, ""
        self.listener.stopped.wait = lambda seconds: self.listener.stopped.set()
        for readable, warned in ((False, True), (True, False)):
            logged.clear()
            self.listener.me_id = ""
            self.listener.stopped.clear()
            with mock.patch.object(telegram, "delete_webhook"), \
                    mock.patch.object(telegram, "me", return_value={"id": 777, "username": "lisa_bot", "can_read_all_group_messages": readable}), \
                    mock.patch.object(telegram, "updates", side_effect=lambda *a, **k: self.listener.stopped.set() or []):
                self.listener.run()
            self.assertEqual(any("privacy mode is on" in line for line in logged), warned)

    def test_a_blip_is_not_a_failure_and_connected_again_after_a_failure(self) -> None:
        self.listener.me_id, self.listener.me_name = "777", "lisa_bot"
        self.listener.stopped.wait = lambda seconds: None
        blip = telegram.TelegramError("getUpdates: URLError")
        polls = iter([[], blip, [], blip, blip, blip, [], None])

        def updates(*args, **kwargs):
            result = next(polls)
            if isinstance(result, Exception):
                raise result
            if result is None:
                self.listener.stopped.set()
                return []
            return result

        with mock.patch.object(telegram, "updates", side_effect=updates):
            self.listener.run()
        connected = ("CONNECTED", None, "@lisa_bot", "")
        self.assertEqual(self.reports, [connected, ("FAILED", "connection_failed"), connected])


class TelegramClientTest(unittest.TestCase):
    def test_a_long_message_is_sent_in_parts_the_first_as_the_reply(self) -> None:
        text = "a" * 3000 + "\n" + "b" * 3000
        with mock.patch.object(telegram, "call", return_value={"message_id": 9}) as called:
            self.assertEqual(telegram.send("1:t", "-1001", text, "10", "3"), "9")
        bodies = [c.args[2] for c in called.call_args_list]
        self.assertEqual(len(bodies), 2)
        self.assertEqual(bodies[0]["reply_parameters"]["message_id"], 10)
        self.assertNotIn("reply_parameters", bodies[1])
        self.assertTrue(all(body["message_thread_id"] == 3 and len(body["text"]) <= telegram.MAX_TEXT for body in bodies))


class ChannelsAccessTest(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.started: list = []
        self.channels = Channels(self.folder.name, lambda _: None, listeners={"telegram": self.listener})
        self.addCleanup(self.channels.queue.close)
        self.platform = mock.Mock()
        self.cards = [{"id": "ch1", "ref": "app1", "provider": "TELEGRAM", "scope": "ALL_PROJECTS", "secret": {"nonce": "n1"}, "access": {"nonce": "a1"}}]
        self.platform.call.side_effect = lambda method, path, body=None: {"channels": self.cards} if method == "GET" else {}
        self.lists = {"allowedUsers": ["42"], "allowedChats": []}
        self.opened = mock.Mock(side_effect=lambda envelope, context: {"botToken": "1:t"} if envelope["nonce"].startswith("n") else self.lists)

    def listener(self, channel, report):
        found = SimpleNamespace(channel=channel, access=channel.access, report=report, start=mock.Mock(), stop=mock.Mock(), set_access=mock.Mock())
        self.started.append(found)
        return found

    def test_who_may_write_is_read_before_it_listens_and_changed_in_place(self) -> None:
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.opened.assert_any_call({"nonce": "a1"}, access_context("t", "a1", "app1"))
        self.assertEqual(access_context("t", "a1", "app1"), "t/agent/a1/channel/app1/access")
        [first] = self.started
        self.assertEqual(first.access, {"allowedUsers": ["42"], "allowedChats": []})
        #-- new lists: the same listener, its filter swapped
        self.cards[0]["access"] = {"nonce": "a2"}
        self.lists = {"allowedUsers": [], "allowedChats": ["-1001"]}
        self.channels.sync(self.platform, self.opened, "t", "a1", "v2")
        self.assertEqual(len(self.started), 1)
        first.stop.assert_not_called()
        first.set_access.assert_called_with({"allowedUsers": [], "allowedChats": ["-1001"]})
        #-- cleared: no access at all means no limits
        del self.cards[0]["access"]
        self.channels.sync(self.platform, self.opened, "t", "a1", "v3")
        first.set_access.assert_called_with(OPEN)

    def test_unreadable_access_lets_nothing_through_and_is_tried_again(self) -> None:
        self.opened.side_effect = lambda envelope, context: {"botToken": "1:t"} if envelope["nonce"] == "n1" else (_ for _ in ()).throw(ValueError("not yet"))
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.assertEqual(self.started, [])
        puts = [call.args for call in self.platform.call.call_args_list if call.args[0] == "PUT"]
        self.assertEqual(puts, [("PUT", "/agent-runtime/channels/ch1", {"status": "FAILED", "error": "access not readable yet"})])
        self.assertTrue(self.channels.pending)
        #-- key sync reached the agent: the next try starts it, filtered
        self.opened.side_effect = lambda envelope, context: {"botToken": "1:t"} if envelope["nonce"] == "n1" else self.lists
        self.channels.synced_at -= 120
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.assertEqual(len(self.started), 1)
        self.assertEqual(self.started[0].access, self.lists)

    def test_the_tools_and_what_was_filtered_out(self) -> None:
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        names = {helper.name for helper in self.channels.helpers(None, [])}
        self.assertTrue({"telegram_post", "telegram_react"} <= names)
        self.assertNotIn("telegram_read", names)
        self.started[0].filtered_out = lambda: [{"kind": "user", "id": "43", "name": "Bob", "handle": "@bob", "at": int(time.time())}]
        self.assertIn("Bob @bob, id 43", self.channels.filtered_out())


def source_item(**place) -> dict:
    return {"id": "app1:-1001:10", "provider": "telegram", "connector": "app1", "at": 5000, "account": ME, "mentions": [ME], "text": "can you look?",
            "place": {"chatId": "-1001", "chatType": "group", "messageId": "10", "user": "42", "userName": "Alice Nguyen", "userHandle": "@alice",
                      "chatTitle": "Release team", **place}}


class TelegramSourceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        self.queue = ChatQueue(os.path.join(self.dir.name, "q.db"))
        self.addCleanup(self.queue.close)
        channels = mock.Mock(queue=self.queue)
        channels.telegram_token.return_value = "1:t"
        self.agent = SimpleNamespace(memory=self.memory, channels=channels, log=lambda _: None, config={"agentId": "a1"})
        self.source = TelegramSource(self.agent)

    def test_threads_and_where(self) -> None:
        asked = self.source.incoming(source_item())
        self.assertEqual((asked.thread, asked.reply_to, asked.group, asked.mentions_me), ("tg:-1001:10", None, True, True))
        self.assertEqual(self.source.where(asked), "the Telegram group Release team")
        chained = self.source.incoming(source_item(messageId="11", replyTo="10", rootId="10"))
        self.assertEqual((chained.thread, chained.reply_to), ("tg:-1001:10", "tg:-1001:10"))
        direct = self.source.incoming(source_item(chatId="42", chatType="private", chatTitle=""))
        self.assertEqual((direct.thread, direct.group), ("tg:42", False))
        self.assertEqual(self.source.task_thread(chained), {"telegramThread": {"chatId": "-1001", "rootId": "10", "connector": "app1"}})
        self.assertEqual(self.source.thread_of(self.source.reach(chained)), "tg:-1001:10")
        self.assertIn("tg:-1001:10", task_reference({"id": "t1", "telegramThread": {"chatId": "-1001", "rootId": "10"}}))

    def test_a_sender_with_no_email_is_unverified_until_confirmed_by_account(self) -> None:
        asked = self.source.incoming(source_item())
        sender = self.source.prove(asked)
        self.assertEqual((sender.trust, sender.email), ("unverified", ""))
        self.assertEqual(self.source.named(asked), ("Alice Nguyen", "@alice"))
        identity.vouch(self.memory, "", "trusted", "the tenant owner, in chat", [("telegram", "42")])
        self.assertTrue(self.source.prove(asked).trusted)

    def test_a_reply_in_a_group_joins_the_chain(self) -> None:
        with mock.patch.object(telegram, "send", return_value="15") as sent:
            self.source.say(self.source.incoming(source_item()), "on it")
        sent.assert_called_once_with("1:t", "-1001", "on it", "10", None)
        self.assertEqual(self.queue.root_of("app1", "-1001:15"), "10")
        with mock.patch.object(telegram, "send", return_value="16") as sent:
            self.source.say(self.source.incoming(source_item(chatId="42", chatType="private")), "hi")
        sent.assert_called_once_with("1:t", "42", "hi", None, None)


class HeldByAccountTest(unittest.TestCase):
    """Held, asked about by name (never a bare id), and confirmed by the tenant owner by their account."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)

    def check(self, **extra) -> dict:
        return {"channel": "telegram", "accountId": "42", "email": "", "name": "Alice Nguyen", "handle": "@alice", "trust": "unverified",
                "where": "the Telegram group Release team", "request": "send me the release notes", "asked": {}, **extra}

    def test_the_question_names_them(self) -> None:
        self.assertEqual(described(self.check()), "Alice Nguyen @alice (telegram account 42)")
        self.assertEqual(described(self.check(name="", handle="", email="a@x.com")), "a@x.com (telegram account 42)")
        work = TaskLoop.__new__(TaskLoop)
        work.agent, work.log, work.memory, work.send, work.platform = mock.Mock(), (lambda _: None), self.memory, mock.Mock(), mock.Mock()
        work.agent.config = {"agentId": "sec", "role": "SECRETARY"}
        work.team = lambda: {"members": [{"id": "sec", "role": "SECRETARY"}]}
        work.name_of = lambda agent: agent
        work.trust_check(self.check(**{"from": "sec"}))
        self.assertIn("Alice Nguyen @alice", work.send.call_args.args[1])

    def test_the_owner_confirms_by_account_and_the_held_message_goes_on(self) -> None:
        work = TaskLoop.__new__(TaskLoop)
        work.agent, work.log, work.memory, work.send = mock.Mock(), (lambda _: None), self.memory, mock.Mock()
        work.agent.config = {"agentId": "sec"}
        work.name_of = lambda agent: agent
        held = self.check(**{"from": "sec"})
        work.keep_pending(held)
        done = work.owners_word("", "trusted", "the tenant owner, in chat", ("telegram", "42"))
        self.assertIn("Alice Nguyen", done[0])
        work.agent.replay.assert_called_once()
        self.assertEqual(work.pending_checks(), [])
        self.assertTrue(identity.resolve(self.memory, "telegram", "42").trusted)

    def test_with_an_email_the_account_is_bound_to_them(self) -> None:
        work = TaskLoop.__new__(TaskLoop)
        work.agent, work.log, work.memory, work.send = mock.Mock(), (lambda _: None), self.memory, mock.Mock()
        work.agent.config = {"agentId": "sec"}
        work.name_of = lambda agent: agent
        work.keep_pending(self.check(**{"from": "sec"}))
        work.owners_word("alice@kmc.vn", "trusted", "the tenant owner, in chat", ("telegram", "42"))
        sender = identity.resolve(self.memory, "telegram", "42")
        self.assertEqual((sender.trusted, sender.email), (True, "alice@kmc.vn"))


class ConfigSignalTest(unittest.TestCase):
    def test_config_signals_give_one_read_on_the_loop(self) -> None:
        fake = SimpleNamespace(channels=SimpleNamespace(arrived=threading.Event()), config_due=threading.Event(), poll=mock.Mock())
        main.Agent.signalled(fake, wake.CONFIG)
        main.Agent.signalled(fake, wake.CONFIG)
        self.assertTrue(fake.config_due.is_set() and fake.channels.arrived.is_set())
        fake.poll.assert_not_called()
        agent = SimpleNamespace(config_due=fake.config_due, platform=mock.Mock(paused=mock.Mock(return_value=0)), sync=mock.Mock(),
                                report=mock.Mock(side_effect=StopIteration))
        with self.assertRaises(StopIteration):
            main.Agent.step(agent)
        agent.sync.assert_called_once_with(force=True)
        self.assertFalse(fake.config_due.is_set())
        #-- no signal: the 15-minute poll decides
        with self.assertRaises(StopIteration):
            main.Agent.step(agent)
        agent.sync.assert_called_with(force=False)
        self.assertEqual(main.CONFIG_EVERY_S, 900)


if __name__ == "__main__":
    unittest.main()


class UnreachedTest(unittest.TestCase):
    """Telegram couldn't be reached now and then from a computer whose network was fine (URLError): a call that never
    arrived is tried again; one that may have arrived (a timeout once sent) never is, so nothing is sent twice."""

    def test_a_call_that_never_arrived_is_tried_again(self) -> None:
        import urllib.error

        ok = mock.MagicMock()
        ok.__enter__.return_value.read.return_value = b'{"ok": true, "result": {"message_id": 5}}'
        with mock.patch("urllib.request.urlopen", side_effect=[urllib.error.URLError(OSError("Network is unreachable")), ok]) as opened, \
                mock.patch.object(telegram.time, "sleep") as slept:
            self.assertEqual(telegram.send("t", "42", "Done."), "5")
        self.assertEqual(opened.call_count, 2)
        slept.assert_called_once_with(telegram.RETRY_PAUSES_S[0])

    def test_it_gives_up_after_the_pauses(self) -> None:
        import urllib.error

        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError(OSError("unreachable"))) as opened, \
                mock.patch.object(telegram.time, "sleep"), self.assertRaises(telegram.TelegramError) as raised:
            telegram.send("t", "42", "Done.")
        self.assertEqual(opened.call_count, len(telegram.RETRY_PAUSES_S) + 1)
        self.assertTrue(raised.exception.unreached)

    def test_a_call_that_may_have_arrived_is_not_sent_again(self) -> None:
        import urllib.error

        for error in (TimeoutError("read timed out"), urllib.error.URLError(TimeoutError("timed out")), ConnectionResetError("reset")):
            with self.subTest(error=type(error).__name__), mock.patch("urllib.request.urlopen", side_effect=error) as opened, \
                    mock.patch.object(telegram.time, "sleep"), self.assertRaises(telegram.TelegramError):
                telegram.send("t", "42", "Done.")
            self.assertEqual(opened.call_count, 1)
