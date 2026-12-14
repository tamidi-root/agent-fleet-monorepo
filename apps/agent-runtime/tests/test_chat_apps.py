"""The agent's own Slack and Lark apps (design/chat-socket-plan.md §4, §10.4): the local chat queue, the delivery rule,
the listeners, the apps as the platform lists them, the projects a message through an app may be about, the tools'
refusal, and memory held by an app."""

import json
import os
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import chat_queue, main
from agent_runtime.channels import Channels, channel_context
from agent_runtime.chat_queue import ChatQueue
from agent_runtime.lark_bot import keep as lark_keep, lark_item
from agent_runtime.memory import ANY_PROJECT, GENERAL, Memory, Reach
from agent_runtime.slack_bot import SlackListener, keep as slack_keep, slack_item


def queue_in(test: unittest.TestCase) -> ChatQueue:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    queue = ChatQueue(os.path.join(folder.name, "chat-queue.db"))
    test.addCleanup(queue.close)
    return queue


def item(text: str = "hi", user: str = "U9") -> dict:
    return {"provider": "slack", "connector": "app1", "text": text, "files": [], "mentions": [], "place": {"channel": "D1", "user": user}}


class QueueTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)

    def ready(self, **extra) -> list[dict]:
        """What take() hands out once the burst window has passed."""
        with mock.patch.object(chat_queue, "now_ms", return_value=int(time.time() * 1000) + 5000):
            return self.queue.take(**extra)

    def test_saved_once_and_a_redelivery_dropped_even_after_it_is_done(self) -> None:
        self.assertTrue(self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000))
        self.assertFalse(self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000))
        [taken] = self.ready()
        self.assertEqual(taken["id"], "app1:D1:1.0")
        self.assertTrue(taken["seenAt"] and taken["deliveredAt"])
        self.queue.done(taken["id"])
        #-- a tombstone: Slack sending the envelope again, or a catch-up reading it, adds nothing
        self.assertFalse(self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000))
        self.assertEqual(self.ready(), [])
        self.assertEqual(self.queue.last_at("app1"), 1000)

    def test_a_fresh_message_waits_for_the_rest_of_its_burst(self) -> None:
        self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000)
        self.assertEqual(self.queue.take(), [])
        self.assertEqual(len(self.ready()), 1)

    def test_a_burst_from_one_person_in_one_place_is_one_message(self) -> None:
        self.queue.save("app1", "slack", "D1:1.0", item("first"), "slack:D1", "U9", 1000)
        self.queue.save("app1", "slack", "D1:1.1", item("second"), "slack:D1", "U9", 1100)
        self.queue.save("app1", "slack", "D1:1.2", item("from someone else", "U5"), "slack:D1", "U5", 1200)
        taken = self.ready()
        self.assertEqual([entry["text"] for entry in taken], ["first\nsecond", "from someone else"])
        self.assertEqual(taken[0]["merged"], ["app1:D1:1.1"])
        #-- handled together: neither comes back
        self.queue.done(taken[0]["id"])
        self.queue.done(taken[1]["id"])
        self.assertEqual(self.ready(), [])

    def test_a_failure_counts_its_tries_and_gives_up(self) -> None:
        self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000)
        [taken] = self.ready()
        self.assertEqual(self.queue.failed(taken["id"]), 1)
        #-- back after RETRY_S, not before
        self.assertEqual(self.ready(), [])
        later = int(time.time() * 1000) + chat_queue.RETRY_S * 1000 * 5
        with mock.patch.object(chat_queue, "now_ms", return_value=later):
            self.assertEqual(len(self.queue.take()), 1)
        self.assertEqual(self.queue.failed(taken["id"]), 2)
        self.assertEqual(self.queue.failed(taken["id"]), chat_queue.MAX_TRIES)
        with mock.patch.object(chat_queue, "now_ms", return_value=later * 2):
            self.assertEqual(self.queue.take(), [])
        self.assertEqual(self.queue.waiting(), 0)

    def test_waiting_for_credit_is_not_a_failed_try(self) -> None:
        self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000)
        [taken] = self.ready()
        for _ in range(chat_queue.MAX_TRIES + 1):
            self.queue.later(taken["id"], 300)
        self.assertEqual(self.ready(), [])
        with mock.patch.object(chat_queue, "now_ms", return_value=int(time.time() * 1000) + 301_000):
            self.assertEqual(len(self.queue.take()), 1)
        #-- never given up for it: its first real failure is its first try
        self.assertEqual(self.queue.failed(taken["id"]), 1)

    def test_one_under_way_is_not_handed_out_again(self) -> None:
        self.queue.save("app1", "slack", "D1:1.0", item(), "slack:D1", "U9", 1000)
        self.assertEqual(self.ready(under_way={"app1:D1:1.0"}), [])


class SlackDeliveryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)

    def event(self, **extra) -> dict:
        return {"type": "message", "channel": "C1", "channel_type": "channel", "ts": "10.0", "user": "U9", "text": "hello", **extra}

    def test_a_direct_message_a_mention_and_a_reply_in_its_thread(self) -> None:
        direct = slack_item(self.event(channel="D1", channel_type="im"), "app1", "UME01", self.queue)
        self.assertEqual((direct["connector"], direct["account"], direct["place"]["channelType"]), ("app1", "UME01", "im"))
        self.assertIsNone(slack_item(self.event(), "app1", "UME01", self.queue))
        mention = slack_item(self.event(text="<@UME01> can you look?"), "app1", "UME01", self.queue)
        self.assertEqual(mention["mentions"], ["UME01"])
        #-- mentioned in the channel: the bot is in that thread now, and a reply there needs no mention
        self.assertTrue(slack_keep(self.queue, mention))
        reply = slack_item(self.event(ts="11.0", thread_ts="10.0", text="and this too"), "app1", "UME01", self.queue)
        self.assertEqual(reply["place"]["threadTs"], "10.0")
        #-- another app's thread is not this one's
        self.assertIsNone(slack_item(self.event(ts="11.0", thread_ts="10.0"), "app2", "UME01", self.queue))

    def test_a_reply_on_the_bots_answer_reaches_it_and_goes_on_with_the_conversation(self) -> None:
        #-- answered in the channel as a new message (12.0): a reply on it needs no mention
        self.queue.answered("app1", "C1:12.0", "slack:C1:10.0")
        reply = slack_item(self.event(ts="13.0", thread_ts="12.0", text="why Friday?"), "app1", "UME01", self.queue)
        self.assertEqual(reply["place"]["threadTs"], "12.0")
        self.assertEqual(self.queue.conversation_of("app1", "C1:12.0"), "slack:C1:10.0")
        self.assertEqual(self.queue.conversation_of("app2", "C1:12.0"), "")

    def test_bots_and_its_own_messages_are_dropped(self) -> None:
        for event in (self.event(channel="D1", channel_type="im", bot_id="B1"), self.event(channel="D1", channel_type="im", subtype="bot_message"),
                      self.event(channel="D1", channel_type="im", user="UME01"), self.event(channel="D1", channel_type="im", subtype="message_changed"),
                      self.event(text="<@UME01> hi", bot_profile={"name": "Steve"})):
            self.assertIsNone(slack_item(event, "app1", "UME01", self.queue), event)


class LarkDeliveryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.queue = queue_in(self)

    def event(self, sender_type: str = "user", user: str = "ou_9", **message) -> dict:
        return {"sender": {"sender_type": sender_type, "sender_id": {"open_id": user}},
                "message": {"message_id": "om_1", "chat_id": "oc_1", "chat_type": "group", "message_type": "text",
                            "content": json.dumps({"text": "@_user_1 please check"}), "create_time": "1700000000000", **message}}

    def test_a_direct_chat_a_mention_and_a_reply_in_its_thread(self) -> None:
        self.assertEqual(lark_item(self.event(chat_type="p2p"), "app2", "ou_me", self.queue)["place"]["chatType"], "p2p")
        self.assertIsNone(lark_item(self.event(), "app2", "ou_me", self.queue))
        mention = lark_item(self.event(mentions=[{"key": "@_user_1", "name": "Lisa", "id": {"open_id": "ou_me"}}]), "app2", "ou_me", self.queue)
        self.assertEqual(mention["text"], "@Lisa please check")
        self.assertTrue(lark_keep(self.queue, mention))
        reply = lark_item(self.event(message_id="om_2", root_id="om_1"), "app2", "ou_me", self.queue)
        self.assertEqual(reply["place"]["rootId"], "om_1")

    def test_apps_and_its_own_messages_are_dropped(self) -> None:
        self.assertIsNone(lark_item(self.event(sender_type="app", chat_type="p2p"), "app2", "ou_me", self.queue))
        self.assertIsNone(lark_item(self.event(user="ou_me", chat_type="p2p"), "app2", "ou_me", self.queue))


class FakeSocket:
    def __init__(self, frames: list[dict], queue: ChatQueue) -> None:
        self.frames, self.queue, self.sent = list(frames), queue, []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def recv(self, timeout: float = 0):
        if not self.frames:
            return json.dumps({"type": "disconnect"})
        return json.dumps(self.frames.pop(0))

    def send(self, text: str) -> None:
        #-- an acknowledgement goes out only once the message is saved
        self.sent.append((json.loads(text), self.queue.waiting()))


class SlackListenerTest(unittest.TestCase):
    def test_saved_then_acknowledged_and_reported_connected(self) -> None:
        queue = queue_in(self)
        reports = []
        listener = SlackListener("app1", "xoxb-1", "xapp-1", queue, lambda *args: reports.append(args), mock.Mock(), lambda _: None)
        listener.me = "UME01"
        socket = FakeSocket([{"type": "hello"}, {"type": "events_api", "envelope_id": "e1", "payload": {"event": {
            "type": "message", "channel": "D1", "channel_type": "im", "ts": "10.0", "user": "U9", "text": "hi"}}}], queue)
        with mock.patch("agent_runtime.slack_bot.slack.call", return_value={"url": "wss://x"}), mock.patch("websockets.sync.client.connect", return_value=socket), \
                mock.patch.object(SlackListener, "catch_up"):
            listener.connect({"user": "UME01", "name": "lisa", "teamName": "KMC"})
        self.assertEqual(reports, [("CONNECTED", None, "lisa", "KMC")])
        self.assertEqual(socket.sent, [({"envelope_id": "e1"}, 1)])
        listener.arrived.set.assert_called_once()


class ChannelsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.started: list = []
        self.channels = Channels(self.folder.name, lambda _: None, listeners={"slack": self.listener, "lark": self.listener})
        self.addCleanup(self.channels.queue.close)
        self.platform = mock.Mock()
        self.cards = [{"id": "ch1", "ref": "app1", "provider": "SLACK", "scope": "PROJECTS", "projectIds": ["p1", "p2"], "secret": {"nonce": "n1"}}]
        self.platform.call.side_effect = lambda method, path, body=None: {"channels": self.cards} if method == "GET" else {}
        self.opened = mock.Mock(return_value={"botToken": "xoxb-1", "appToken": "xapp-1"})

    def listener(self, channel, report):
        found = SimpleNamespace(channel=channel, report=report, start=mock.Mock(), stop=mock.Mock())
        self.started.append(found)
        return found

    def test_listened_to_reported_and_closed_on_removal_or_new_credentials(self) -> None:
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.opened.assert_called_once_with({"nonce": "n1"}, channel_context("t", "a1", "app1"))
        self.assertEqual(channel_context("t", "a1", "app1"), "t/agent/a1/channel/app1")
        first = self.started[0]
        first.start.assert_called_once()
        #-- the same version: nothing fetched again
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.assertEqual([call.args[0] for call in self.platform.call.call_args_list], ["GET"])
        #-- reported on change only, never a credential
        first.report("CONNECTED", None, "lisa", "KMC")
        first.report("CONNECTED", None, "lisa", "KMC")
        puts = [call.args for call in self.platform.call.call_args_list if call.args[0] == "PUT"]
        self.assertEqual(puts, [("PUT", "/agent-runtime/channels/ch1", {"status": "CONNECTED", "handle": "lisa", "workspace": "KMC"})])
        #-- new credentials: the old connection closes, a new one opens
        self.cards[0]["secret"] = {"nonce": "n2"}
        self.channels.sync(self.platform, self.opened, "t", "a1", "v2")
        first.stop.assert_called_once()
        self.assertEqual(len(self.started), 2)
        #-- removed: closed
        self.cards.clear()
        self.channels.sync(self.platform, self.opened, "t", "a1", "v3")
        self.started[1].stop.assert_called_once()
        self.assertEqual(self.channels.items, {})

    def test_unreadable_credentials_are_tried_again(self) -> None:
        self.opened.side_effect = [ValueError("not sealed for this agent"), {"botToken": "xoxb-1"}]
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.assertEqual(self.started, [])
        self.channels.synced_at -= 120
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        self.assertEqual(len(self.started), 1)

    def test_a_tool_refuses_a_project_the_app_does_not_cover(self) -> None:
        self.channels.sync(self.platform, self.opened, "t", "a1", "v1")
        mine = ["p1", "p2", "p3"]
        post = {helper.name: helper for helper in self.channels.helpers("p3", mine)}["slack_post"]
        with mock.patch("agent_runtime.channels.slack.post") as posted:
            said = post.run({"channel": "C1", "text": "the p3 release is out"})
        self.assertTrue(said.startswith("Refused"), said)
        posted.assert_not_called()
        post = {helper.name: helper for helper in self.channels.helpers("p1", mine)}["slack_post"]
        with mock.patch("agent_runtime.channels.slack.post", return_value="5.0") as posted, mock.patch("agent_runtime.channels.slack.permalink", return_value=""):
            self.assertIn("Posted", post.run({"channel": "C1", "text": "the p1 release is out"}))
        self.assertEqual(posted.call_args.args[0], "xoxb-1")
        #-- a project the agent left is no longer the app's, even though it was chosen
        self.assertEqual(self.channels.get("app1").projects(["p2", "p3"]), ["p2"])
        self.assertFalse(self.channels.covers("app1", "p1", ["p2", "p3"]))
        #-- a platform id, an email or a name isn't a Slack target: the person is told with tell_person
        with mock.patch("agent_runtime.channels.slack.post") as posted:
            said = post.run({"channel": "6b1a4def966729a860709040", "text": "the p1 release is out"})
        self.assertIn("tell_person", said)
        posted.assert_not_called()
        self.assertIn("tell_person", post.run({"channel": "thong@tamidi.com", "text": "hi"}))
        #-- no Lark app: no Lark tools
        self.assertNotIn("lark_post", {helper.name for helper in self.channels.helpers("p1", mine)})


class AppProjectTest(unittest.TestCase):
    """chat_project through an app picks only among the app's projects the agent is still on (§4)."""

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.memory = Memory(os.path.join(folder.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        agent = main.Agent.__new__(main.Agent)
        agent.memory = self.memory
        agent.config = {"tenantId": "t", "agentId": "a1", "name": "Lisa", "role": "ENGINEER"}
        agent.knowledge = SimpleNamespace(projects=[{"id": "p1", "name": "Atlas"}, {"id": "p2", "name": "Borealis"}, {"id": "p3", "name": "Comet"}])
        agent.work = mock.Mock()
        agent.connectors = mock.Mock(offered=[])
        apps = {"app1": SimpleNamespace(ref="app1", scope="PROJECTS", project_ids=["p1", "p2"]),
                "app2": SimpleNamespace(ref="app2", scope="PROJECTS", project_ids=["p3", "p9"])}
        for app in apps.values():
            app.projects = lambda mine, app=app: [project for project in app.project_ids if project in mine]
        agent.channels = mock.Mock()
        agent.channels.get.side_effect = apps.get
        self.agent = agent

    def test_task_then_remembered_then_named_then_the_only_one_then_ask(self) -> None:
        agent = self.agent
        agent.work.detail.return_value = {"task": {"projectId": "p2"}}
        self.assertEqual(agent.chat_project("about that task", [], "slack:C1", "app1", about={"id": "t1"}), "p2")
        #-- a task on a project outside the app is not taken
        agent.work.detail.return_value = {"task": {"projectId": "p3"}}
        self.assertEqual(agent.chat_project("about that task", [], "slack:C1", "app1", about={"id": "t1"}), GENERAL)
        #-- named: only among the app's projects; then remembered for the channel
        self.assertEqual(agent.chat_project("how is Comet going?", [], "slack:C1", "app1"), GENERAL)
        self.assertEqual(agent.chat_project("how is Borealis going?", [], "slack:C1", "app1"), "p2")
        self.assertEqual(agent.chat_project("and now?", [], "slack:C1", "app1"), "p2")
        #-- the only one of its projects the agent is still on
        self.assertEqual(agent.chat_project("hi", [], "lark:oc_1", "app2"), "p3")
        #-- the secretary is company-wide
        agent.config["role"] = "SECRETARY"
        self.assertIs(agent.chat_project("hi", [], "lark:oc_1", "app2"), ANY_PROJECT)

    def test_an_app_with_no_projects_left_says_so_without_a_turn(self) -> None:
        agent = self.agent
        agent.knowledge.projects = [{"id": "p1", "name": "Atlas"}]
        agent.channels.get.side_effect = {"app2": SimpleNamespace(ref="app2", scope="PROJECTS", projects=lambda mine: [])}.get
        source = main.AppSource(agent)
        source.provider = "lark"
        source.say = mock.Mock()
        incoming = SimpleNamespace(raw={"connector": "app2"}, thread="lark:oc_1", said="hello", provider="lark", reply_to=None, group=True)
        with mock.patch.object(main.Agent, "party_of", return_value="Hanny"):
            self.assertTrue(agent.left_app(incoming, source))
        source.say.assert_called_once_with(incoming, main.NOT_ON_IT_REPLY, threaded=False)
        #-- what they said is held by the app, not general
        [event] = self.memory.recent(project=Reach(frozenset(), "app2"))
        self.assertEqual(event["text"], "hello")
        self.assertEqual(self.memory.recent(project=GENERAL), [])


class HeldByAppTest(unittest.TestCase):
    """What an app's conversation teaches while its project is unknown is held by the app: recalled through that app only."""

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.memory = Memory(os.path.join(folder.name, "memory.db"))
        self.addCleanup(self.memory.db.close)

    def test_an_org_a_fact_is_not_recalled_on_the_org_b_app_or_project(self) -> None:
        node = self.memory.upsert("decision", "Release freeze", "Org A freezes releases on Fridays", project_id="", held_by="appA")
        self.assertEqual(node, self.memory.resolve("decision", "Release freeze", held_by="appA"))
        self.assertTrue(node.startswith("decision:@appA:"))
        general = self.memory.upsert("lesson", "Write short replies", "Short replies are read", project_id="")
        on_a = Reach(frozenset(["pA"]), "appA")
        found = {item.id for item in self.memory.search("releases Fridays freeze replies", project=on_a)}
        self.assertIn(node, found)
        self.assertIn(general, {item.id for item in self.memory.search("short replies", project=on_a)})
        for elsewhere in (Reach(frozenset(["pB"]), "appB"), "pB", "pA", GENERAL, ANY_PROJECT):
            self.assertNotIn(node, {item.id for item in self.memory.search("releases Fridays freeze", project=elsewhere)}, elsewhere)
        #-- the same name on another app is another entry
        self.assertNotEqual(self.memory.resolve("decision", "Release freeze", held_by="appB"), node)
        self.assertNotEqual(self.memory.resolve("decision", "Release freeze"), node)

    def test_chat_held_by_an_app_stays_with_it(self) -> None:
        self.memory.digest("slack:D1", "user", "our launch is on the 12th", sender="Hanny", held_by="appA")
        self.memory.digest("slack:D2", "user", "lunch at noon", sender="Ann", project="pB")
        self.assertEqual([event["text"] for event in self.memory.recent(project=Reach(frozenset(["pA"]), "appA"))], ["our launch is on the 12th"])
        for elsewhere in (Reach(frozenset(["pB"]), "appB"), "pA", ANY_PROJECT):
            self.assertNotIn("our launch is on the 12th", [event["text"] for event in self.memory.recent(project=elsewhere)], elsewhere)

    def test_old_memory_and_schema_upgrade(self) -> None:
        columns = {row[1] for row in self.memory.db.execute("pragma table_info(nodes)")}
        self.assertIn("held_by", columns)
        self.assertIn("held_by", {row[1] for row in self.memory.db.execute("pragma table_info(digests)")})


if __name__ == "__main__":
    unittest.main()
