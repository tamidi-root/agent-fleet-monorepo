"""Where messages come from (sources.py): each source turns its own item into the generic Incoming, proves who sent it,
says the reply where it came from, and acks it its own way. Nothing below the source reads a provider's fields."""

import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, sources
from agent_runtime.platform import PlatformError
from agent_runtime.tasks import TaskLoop
from agent_runtime.jobs import Job
from agent_runtime.sources import (Incoming, InternalSource, JobSource, LarkSource, SlackSource, TeamSource, sources_for,
                                   task_reference)


def fake_agent(**extra) -> SimpleNamespace:
    agent = SimpleNamespace(
        config={"tenantId": "t", "agentId": "a1", "name": "Lisa"}, keys=mock.Mock(), platform=mock.Mock(), memory=mock.Mock(), log=lambda _: None,
        keep_given=lambda text: text, is_owner_user=lambda user: user == "u-owner", owner={"emails": ["thong@tamidi.com"]},
        work=mock.Mock(asking=False), connectors=mock.Mock(),
        channels=mock.Mock(),
    )
    #-- as TaskLoop.open: through the key socket (with the team's keys there)
    agent.work.open.side_effect = lambda envelope, context: agent.keys.open_json(envelope, context)
    agent.channels.slack_token.return_value = "xoxb-1"
    agent.channels.lark_client.return_value = ("https://open.larksuite.com", "t-1")
    agent.channels.queue.conversation_of.return_value = ""
    for name, value in extra.items():
        setattr(agent, name, value)
    return agent


def slack_item(**place) -> dict:
    return {"id": "s1", "provider": "slack", "connector": "c1", "at": 5, "account": "U_ME", "mentions": [], "text": " hi ",
            "place": {"channel": "C1", "channelType": "channel", "ts": "1.0", "user": "U9", **place}}


def lark_item(**place) -> dict:
    return {"id": "l1", "provider": "lark", "connector": "c2", "at": 5, "account": "ou_me", "mentions": [], "text": "hello",
            "place": {"chatId": "oc_1", "chatType": "group", "messageId": "om_1", "user": "ou_9", **place}}


class RegistryTest(unittest.TestCase):
    def test_one_source_per_provider(self) -> None:
        found = sources_for(fake_agent())
        self.assertEqual(set(found), {"internal", "team", "slack", "lark", "telegram", "gchat", "job"})
        self.assertTrue(all(source.provider == name for name, source in found.items()))


class SlackSourceTest(unittest.TestCase):
    def test_a_channel_message_is_its_own_thread_and_a_group(self) -> None:
        incoming = SlackSource(fake_agent()).incoming(slack_item())
        self.assertEqual((incoming.place, incoming.thread, incoming.reply_to), ("slack:C1", "slack:C1:1.0", None))
        self.assertEqual((incoming.text, incoming.group, incoming.mentions_me, incoming.account), ("hi", True, False, "U9"))

    def test_a_reply_in_a_thread_links_to_it(self) -> None:
        incoming = SlackSource(fake_agent()).incoming(slack_item(ts="2.0", threadTs="1.0"))
        self.assertEqual((incoming.thread, incoming.reply_to), ("slack:C1:1.0", "slack:C1:1.0"))

    def test_a_direct_message_is_one_conversation(self) -> None:
        incoming = SlackSource(fake_agent()).incoming({**slack_item(channelType="im", channel="D1"), "mentions": []})
        self.assertEqual((incoming.thread, incoming.group), ("slack:D1", False))

    def test_a_mention_and_a_bot_are_seen(self) -> None:
        incoming = SlackSource(fake_agent()).incoming({**slack_item(bot=True), "mentions": ["U_ME"]})
        self.assertTrue(incoming.mentions_me)
        self.assertTrue(incoming.automated)

    def test_proof_is_the_email_slack_shows(self) -> None:
        agent = fake_agent()
        source = SlackSource(agent)
        incoming = source.incoming(slack_item())
        with mock.patch.object(sources.slack, "user_email", return_value="steve@tamidi.com"), \
                mock.patch.object(sources.identity, "resolve", return_value=identity.Sender("slack", "steve@tamidi.com", "U9", "trusted")) as resolved, \
                mock.patch.object(sources.people, "know_slack", return_value=0):
            sender = source.prove(incoming)
        self.assertTrue(sender.trusted)
        resolved.assert_called_once_with(agent.memory, "slack", "U9", "steve@tamidi.com")

    def test_said_in_its_thread_as_its_bot_and_done_in_its_queue(self) -> None:
        agent = fake_agent()
        source = SlackSource(agent)
        incoming = source.incoming(slack_item(ts="2.0", threadTs="1.0"))
        with mock.patch.object(sources.slack, "post") as posted:
            source.say(incoming, "on it")
        agent.channels.slack_token.assert_called_once_with("c1")
        posted.assert_called_once_with("xoxb-1", "C1", "1.0", "on it")
        #-- the bot is in the thread now: a reply there reaches it without a mention
        agent.channels.queue.join.assert_called_once_with("c1", "C1:1.0")
        source.done(incoming)
        agent.channels.queue.done.assert_called_once_with("s1")
        agent.channels.queue.failed.return_value = 2
        self.assertEqual(source.failed(incoming), 2)

    def test_said_as_a_new_message_and_a_thread_on_it_goes_on_with_the_conversation(self) -> None:
        agent = fake_agent()
        source = SlackSource(agent)
        incoming = source.incoming({**slack_item(channelType="im", channel="D1"), "mentions": []})
        with mock.patch.object(sources.slack, "post", return_value="3.0") as posted:
            source.say(incoming, "Hi!", threaded=False)
        #-- no thread_ts: a new message in the chat; the message it answers stays in the turn's context (message_note)
        posted.assert_called_once_with("xoxb-1", "D1", None, "Hi!")
        agent.channels.queue.answered.assert_called_once_with("c1", "D1:3.0", "slack:D1")
        agent.channels.queue.join.assert_not_called()
        self.assertIn("ts 1.0 in channel D1", source.message_note(incoming))
        agent.channels.queue.conversation_of.side_effect = lambda app, message: "slack:D1" if (app, message) == ("c1", "D1:3.0") else ""
        later = source.incoming({**slack_item(channelType="im", channel="D1", ts="4.0", threadTs="3.0"), "mentions": []})
        #-- the thread they started on the answer: the same conversation; replies go in that thread
        self.assertEqual((later.thread, later.reply_to), ("slack:D1", "slack:D1:3.0"))
        with mock.patch.object(sources.slack, "post") as posted:
            source.say(later, "Sure.", threaded=sources.in_thread(later, "Sure."))
        posted.assert_called_once_with("xoxb-1", "D1", "3.0", "Sure.")

    def test_answered_later_in_the_thread_they_asked_in(self) -> None:
        source = SlackSource(fake_agent())
        origin = source.origin(source.incoming(slack_item(ts="2.0", threadTs="1.0")))
        self.assertEqual(origin, {"where": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}})
        with mock.patch.object(source, "post_in_thread") as posted:
            source.answer_at(origin, "Lisa says: Root TAMIDI.")
        posted.assert_called_once_with({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Lisa says: Root TAMIDI.")

    def test_a_task_carries_its_thread(self) -> None:
        source = SlackSource(fake_agent())
        incoming = source.incoming(slack_item(ts="2.0", threadTs="1.0"))
        self.assertEqual(source.task_thread(incoming), {"slackThread": {"channel": "C1", "threadTs": "1.0", "connector": "c1"}})


class WhereTheReplyGoesTest(unittest.TestCase):
    def incoming(self, group: bool, reply_to: str | None = None) -> Incoming:
        return Incoming(id="1", provider="slack", place="slack:C1", thread="slack:C1:1.0", text="", sent_at=0, group=group, reply_to=reply_to)

    def test_in_a_thread_always_in_the_thread(self) -> None:
        self.assertTrue(sources.in_thread(self.incoming(False, "slack:D1:1.0"), "hi"))
        self.assertTrue(sources.in_thread(self.incoming(True, "slack:C1:1.0"), "hi"))

    def test_work_taken_on_or_slow_goes_in_a_thread(self) -> None:
        self.assertTrue(sources.in_thread(self.incoming(False), "On it.", work=True))
        self.assertTrue(sources.in_thread(self.incoming(True), "On it.", work=True))

    def test_a_plain_answer_is_a_new_message_unless_long_in_a_group(self) -> None:
        long = " ".join(["word"] * sources.THREAD_WORDS)
        self.assertFalse(sources.in_thread(self.incoming(False), "Hi!"))
        self.assertFalse(sources.in_thread(self.incoming(False), long))
        self.assertFalse(sources.in_thread(self.incoming(True), "Friday."))
        self.assertTrue(sources.in_thread(self.incoming(True), long))


class LarkSourceTest(unittest.TestCase):
    def test_a_direct_chat_and_a_group_thread(self) -> None:
        source = LarkSource(fake_agent())
        direct = source.incoming(lark_item(chatType="p2p"))
        self.assertEqual((direct.thread, direct.group, direct.reply_to), ("lark:oc_1", False, None))
        threaded = source.incoming({**lark_item(messageId="om_2", rootId="om_1"), "mentions": ["ou_me"]})
        self.assertEqual((threaded.thread, threaded.reply_to, threaded.group, threaded.mentions_me), ("lark:oc_1:om_1", "lark:oc_1:om_1", True, True))
        self.assertEqual(source.task_thread(threaded), {"larkThread": {"chatId": "oc_1", "rootId": "om_1", "connector": "c2"}})

    def test_said_as_a_reply_in_a_group_and_a_message_in_a_direct_chat(self) -> None:
        agent = fake_agent()
        source = LarkSource(agent)
        with mock.patch.object(sources.lark, "reply") as replied, mock.patch.object(sources.lark, "send", return_value="om_9") as sent:
            source.say(source.incoming(lark_item()), "ok")
            source.say(source.incoming(lark_item(chatType="p2p")), "hi", threaded=False)
        agent.channels.lark_client.assert_called_with("c2")
        replied.assert_called_once_with("https://open.larksuite.com", "t-1", "om_1", "ok")
        sent.assert_called_once_with("https://open.larksuite.com", "t-1", "oc_1", "hi")
        agent.channels.queue.answered.assert_called_once_with("c2", "oc_1:om_9", "lark:oc_1")

    def test_a_reply_to_the_bots_answer_goes_on_with_the_conversation(self) -> None:
        agent = fake_agent()
        agent.channels.queue.conversation_of.side_effect = lambda app, message: "lark:oc_1:om_1" if (app, message) == ("c2", "oc_1:om_9") else ""
        incoming = LarkSource(agent).incoming(lark_item(messageId="om_10", rootId="om_9"))
        self.assertEqual((incoming.thread, incoming.reply_to), ("lark:oc_1:om_1", "lark:oc_1:om_9"))


class InternalConsoleTest(unittest.TestCase):
    def message(self, **extra) -> dict:
        return {"id": "m1", "threadKey": "console:a1", "dedupeKey": "d1", "envelope": {}, "fromUserId": "u-owner", "createdAt": 1000, **extra}

    def test_a_message_and_its_files_and_the_task_it_is_about(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "look at this", "files": [{"name": "a.png", "objectKey": "k"}], "refs": [{"kind": "task", "id": "t9"}]}
        incoming = InternalSource(agent).incoming({"kind": "MESSAGE", "message": self.message(), "leaseToken": "L"})
        self.assertEqual((incoming.place, incoming.thread, incoming.reply_to), ("console:a1", "console:a1", "task:t9"))
        self.assertEqual((incoming.files, incoming.attachments[0]["objectKey"], incoming.raw["leaseToken"]), (["a.png"], "k", "L"))
        self.assertEqual(incoming.said, "look at this\n[attached a.png]")

    def test_a_reply_to_an_earlier_message_and_a_review(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "do this one", "refs": [{"kind": "reply_message", "id": "m0", "text": "Two options: A or B", "fromAgent": True}, {"kind": "task", "id": "t9", "review": "REOPEN"}]}
        incoming = InternalSource(agent).incoming(self.message())
        self.assertEqual((incoming.reply_to, incoming.raw["about"]), ("task:t9", {"id": "t9", "review": "REOPEN"}))
        self.assertEqual(incoming.notes, ['The owner\'s message replies to your earlier message in this chat: "Two options: A or B"'])

    def test_the_owner_is_proven_by_the_console_sign_in(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        source = InternalSource(agent)
        owner = source.prove(source.incoming(self.message()))
        self.assertTrue(owner.owner and owner.trusted)
        other = source.prove(source.incoming(self.message(fromUserId="u-2")))
        self.assertFalse(other.trusted)

    def test_said_on_the_console_thread(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        agent.keys.seal_json.return_value = {"sealed": 1}
        source = InternalSource(agent)
        source.say(source.incoming(self.message()), "hello")
        agent.platform.call.assert_called_once_with("POST", "/agent-runtime/relay/send", {"threadKey": "console:a1", "toAgentIds": [], "toOwner": True,
                                                                                          "dedupeKey": "reply-m1", "envelope": {"sealed": 1}})

    def test_answered_later_in_the_console_with_a_fresh_message(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "ask Lisa my name"}
        agent.keys.seal_json.return_value = {"sealed": 1}
        source = InternalSource(agent)
        origin = source.origin(source.incoming(self.message()))
        self.assertEqual(origin, {"console": "console:a1"})
        source.answer_at(origin, "Lisa says: Root TAMIDI.")
        _, path, body = agent.platform.call.call_args.args
        self.assertEqual((path, body["threadKey"], body["toOwner"]), ("/agent-runtime/relay/send", "console:a1", True))
        #-- not the reply's dedupe key: the turn that asked replied already
        self.assertTrue(body["dedupeKey"].startswith("answer-"))

    def test_its_lease_is_held_until_done_then_acked(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        source = InternalSource(agent)
        incoming = source.incoming({"message": self.message(), "leaseToken": "L"})
        with mock.patch("agent_runtime.tasks.LeaseKeeper") as keeper:
            source.hold_lease(incoming)
            keeper.assert_called_once_with(agent.platform, "L")
            source.done(incoming)
            keeper.return_value.__enter__.return_value.__exit__.assert_called_once()
        agent.platform.call.assert_called_with("POST", "/agent-runtime/inbox/ack", {"leaseToken": "L"})

    def test_a_follow_up_read_first_has_its_pointer_only_acked(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "and also"}
        agent.work.owner_replies.return_value = [self.message(id="m2", createdAt=2000), self.message(id="x", threadKey="other", createdAt=2000)]
        source = InternalSource(agent)
        source.seen["console:a1"] = 1000
        found = source.follow_ups({"console:a1"})
        self.assertEqual([item.id for item in found], ["m2"])
        agent.work.owner_replies.assert_called_once_with(1000)
        #-- under way when its pointer comes: the pointer's lease is held and acked when it is done
        with mock.patch("agent_runtime.tasks.LeaseKeeper"):
            source.hold_lease(found[0])
            self.assertEqual(source.pointer("m2", "L2"), "held")
            source.done(found[0])
        agent.platform.call.assert_called_with("POST", "/agent-runtime/inbox/ack", {"leaseToken": "L2"})
        #-- handled before its pointer came: the pointer is only acked
        late = source.incoming(self.message(id="m3"))
        source.done(late)
        self.assertEqual(source.pointer("m3", "L3"), "ack")
        self.assertEqual(source.pointer("m4", "L4"), "new")

    def test_follow_ups_only_for_a_watched_console_and_never_while_a_run_asks_the_owner(self) -> None:
        agent = fake_agent()
        source = InternalSource(agent)
        self.assertEqual(source.follow_ups({"slack:C1"}), [])
        agent.work.asking = True
        self.assertEqual(source.follow_ups({"console:a1"}), [])
        agent.work.owner_replies.assert_not_called()

    def test_a_failure_brings_it_back_in_a_minute(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        source = InternalSource(agent)
        source.failed(source.incoming({"message": self.message(), "leaseToken": "L"}))
        agent.platform.call.assert_called_once_with("POST", "/agent-runtime/inbox/extend", {"leaseToken": "L", "leaseSeconds": 60})


class InternalAgentTest(unittest.TestCase):
    def message(self, **extra) -> dict:
        return {"id": "r1", "threadKey": "chat:sec:a1", "dedupeKey": "d", "envelope": {}, "fromAgentId": "sec", "projectId": "p1", "createdAt": 1000, **extra}

    def test_a_teammates_message_is_opened_with_the_teams_keys(self) -> None:
        #-- signed with the teammate's own key: without the team's keys the key socket refuses it ("Unknown writer")
        work = TaskLoop.__new__(TaskLoop)
        team = [{"agentId": "sec", "keyId": "k-sec"}]
        work.keys, work.platform = mock.Mock(), mock.Mock()
        work.platform.call.return_value = {"members": [], "keys": team}
        work._team, work._team_at = None, 0.0
        work.keys.open_json.return_value = {"text": "who is this?", "kind": "trust_check"}
        agent = fake_agent(work=work)
        self.assertFalse(InternalSource(agent).claims(self.message()))
        work.keys.open_json.assert_called_once_with({}, sources.relay_context("t", "chat:sec:a1", "d"), team)

    def test_another_agent_is_signed_in_by_the_platform(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "can you check the board?", "kind": "note"}
        agent.work.member.return_value = {"id": "sec", "name": "Sally", "role": "SECRETARY", "email": "sally@tamidi.com"}
        source = InternalSource(agent)
        incoming = source.incoming({"message": self.message(), "leaseToken": "L"})
        self.assertEqual((incoming.place, incoming.thread, incoming.reply_to, incoming.group), ("internal:chat:sec:a1", "chat:sec:a1", "chat:sec:a1", False))
        sender = source.prove(incoming)
        self.assertTrue(sender.trusted and incoming.from_agent)
        self.assertEqual(sender.email, "sally@tamidi.com")
        self.assertEqual(source.task_thread(incoming), {"fromMessageId": "r1"})

    def test_the_reply_goes_back_on_its_thread(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        source = InternalSource(agent)
        source.say(source.incoming(self.message()), "done")
        agent.work.send.assert_called_once_with("sec", "done", "chat:sec:a1", kind="note", project_id="p1")

    def test_a_teammate_asking_is_answered_later_on_its_thread(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "ask Dan"}
        source = InternalSource(agent)
        origin = source.origin(source.incoming(self.message()))
        self.assertEqual(origin, {"agent": "sec", "thread": "chat:sec:a1", "project": "p1"})
        source.answer_at(origin, "Dan says yes.")
        agent.work.send.assert_called_once_with("sec", "Dan says yes.", "chat:sec:a1", kind="note", project_id="p1")

    def test_follow_ups_read_with_relay_since(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "more"}
        agent.platform.call.return_value = {"messages": [self.message(id="r2", createdAt=2000), self.message(id="mine", fromAgentId="a1", createdAt=2001)]}
        source = InternalSource(agent)
        self.assertEqual(source.follow_ups({"chat:sec:a1"}), [])
        source.seen["chat:sec:a1"] = 1000
        found = source.follow_ups({"chat:sec:a1"})
        agent.platform.call.assert_called_once_with("POST", "/agent-runtime/relay/since", {"threadKey": "chat:sec:a1", "after": 1000})
        self.assertEqual([item.id for item in found], ["r2"])

    def test_files_from_an_agent_are_attachments_fetched_through_its_message(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "here it is", "kind": "note", "files": [{"name": "spec.md", "type": "text/markdown", "objectKey": "chat/k"}]}
        incoming = InternalSource(agent).incoming({"message": self.message(), "leaseToken": "L"})
        self.assertEqual(incoming.files, ["spec.md"])
        self.assertEqual(incoming.attachments, [{"name": "spec.md", "type": "text/markdown", "objectKey": "chat/k", "relay": "r1"}])
        self.assertEqual(incoming.said, "here it is\n[attached spec.md]")

    def test_a_message_with_only_a_file_is_an_empty_text_with_an_attachment(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "", "kind": "note", "files": [{"name": "spec.md", "objectKey": "chat/k"}]}
        source = InternalSource(agent)
        self.assertTrue(source.claims(self.message()))
        incoming = source.incoming({"message": self.message(), "leaseToken": "L"})
        self.assertEqual((incoming.text, incoming.files, incoming.said), ("", ["spec.md"], "\n[attached spec.md]"))

    def test_an_agent_gets_plain_text_and_no_typing_a_person_markdown_and_dots(self) -> None:
        agent = fake_agent()
        agent.keys.open_json.return_value = {"text": "hi", "kind": "note"}
        source = InternalSource(agent)
        teammate = source.incoming(self.message())
        person = source.incoming({"id": "m1", "threadKey": "console:a1", "dedupeKey": "d1", "envelope": {}, "fromUserId": "u-owner", "createdAt": 1})
        self.assertIn("Plain text", source.tone_for(teammate))
        self.assertIn("Markdown", source.tone_for(person))
        self.assertEqual((source.shows_typing_for(teammate), source.answers_always(teammate)), (False, False))
        self.assertEqual((source.shows_typing_for(person), source.answers_always(person)), (True, True))
        self.assertEqual((source.where(teammate), source.where(person))[1], "the console chat")

    def test_a_follow_up_that_cant_be_read_is_left(self) -> None:
        agent = fake_agent()
        agent.platform.call.side_effect = PlatformError(500, "X", "down")
        source = InternalSource(agent)
        source.seen["t"] = 1
        self.assertEqual(source.follow_ups({"t"}), [])


class TaskReferenceTest(unittest.TestCase):
    def test_a_task_is_known_by_itself_and_the_thread_it_came_from(self) -> None:
        self.assertEqual(task_reference({"id": "t1", "slackThread": {"channel": "C1", "threadTs": "1.0"}}), ["task:t1", "slack:C1:1.0"])
        self.assertEqual(task_reference({"id": "t1", "larkThread": {"chatId": "oc", "rootId": "om"}}), ["task:t1", "lark:oc:om"])
        self.assertEqual(task_reference({"id": "t1"}), ["task:t1"])

    def test_the_generic_message_names_its_files(self) -> None:
        self.assertEqual(Incoming("i", "slack", "p", "t", "hi", 0, files=["a.pdf"]).said, "hi\n[attached a.pdf]")



class JobSourceTest(unittest.TestCase):
    """A due job, as a message from whoever set it: proven by the giver kept with the job, answered to them."""

    def due(self, giver: dict, opened: dict | None = None, agent=None) -> tuple[JobSource, Incoming]:
        source = JobSource(agent or fake_agent(pause_job=mock.Mock(), sources={}))
        job = Job.of({"id": "j1", "cron": "0 9 * * 1-5", "timezone": "Asia/Ho_Chi_Minh", "giver": giver, "content": {}, "enabled": True, "createdAt": 1})
        return source, source.incoming({"job": job, "slot": 1_764_900_000_000, "opened": opened or {"what": "Summarise yesterday's tasks"}})

    def test_the_run_is_a_message_in_the_jobs_own_conversation(self) -> None:
        _, incoming = self.due({"userId": "u-owner"})
        self.assertEqual((incoming.id, incoming.place, incoming.thread), ("job:j1:1764900000000", "job:j1", "job:j1"))
        self.assertIn("Summarise yesterday's tasks", incoming.text)
        self.assertIn("0 9 * * 1-5", incoming.text)
        self.assertTrue(incoming.mentions_me)
        self.assertFalse(incoming.group)
        self.assertIsNone(incoming.reply_to)

    def test_proven_by_its_giver_now(self) -> None:
        source, incoming = self.due({"userId": "u-owner"})
        sender = source.prove(incoming)
        self.assertTrue(sender.owner)
        self.assertEqual(sender.trust, "trusted")
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        agent.work.member.return_value = {"email": "steve@tamidi.com", "name": "Steve", "role": "PROJECT_MANAGER"}
        source, incoming = self.due({"agentId": "pm"}, agent=agent)
        self.assertEqual((source.prove(incoming).email, incoming.from_agent), ("steve@tamidi.com", True))
        with mock.patch.object(identity, "resolve", return_value=identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")) as resolved:
            source, incoming = self.due({"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"})
            self.assertEqual(source.prove(incoming).email, "hanny@kmc.vn")
        self.assertEqual(resolved.call_args.args[1:], ("slack", "U9"))

    def test_a_giver_no_longer_trusted_pauses_the_job_and_the_run_is_left(self) -> None:
        for giver, found in (({"userId": "u-member"}, None), ({"agentId": "gone"}, None),
                             ({"provider": "lark", "account": "ou_9"}, identity.Sender("lark", "x@y.z", "ou_9", "revoked"))):
            agent = fake_agent(pause_job=mock.Mock(), sources={})
            agent.work.member.return_value = None
            source, incoming = self.due(giver, agent=agent)
            with mock.patch.object(identity, "resolve", return_value=found):
                source.prove(incoming)
            agent.pause_job.assert_called_once_with("j1")
            self.assertTrue(incoming.automated, giver)

    def test_the_result_goes_to_the_giver(self) -> None:
        #-- the owner: in the console, or where they are reached
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        agent.work.reach_of.return_value = ("console", {})
        source, incoming = self.due({"userId": "u-owner"}, agent=agent)
        source.say(incoming, "Yesterday: 3 tasks done.")
        method, path, body = agent.platform.call.call_args.args
        self.assertEqual((path, body["threadKey"], body["toOwner"]), ("/agent-runtime/relay/send", "console:a1", True))
        slack = mock.Mock()
        agent.sources = {"slack": slack}
        agent.work.reach_of.return_value = ("slack", {"channel": "D1", "threadTs": "1.0"})
        source.say(incoming, "Yesterday: 3 tasks done.")
        #-- a new message, not a reply under the owner's last one: kept as the job's, so a reply on it goes on with its runs
        slack.post_new.assert_called_once_with({"channel": "D1", "threadTs": "1.0"}, "Yesterday: 3 tasks done.", "job:j1")
        slack.post_in_thread.assert_not_called()
        #-- the chat refuses it: never lost, the console reaches the owner
        slack.post_new.side_effect = ValueError("which Slack app this thread is on isn't known")
        agent.platform.call.reset_mock()
        source.say(incoming, "Yesterday: 3 tasks done.")
        self.assertEqual(agent.platform.call.call_args.args[2]["threadKey"], "console:a1")
        #-- another agent: a note on the job's internal thread
        source, incoming = self.due({"agentId": "pm"}, {"what": "x", "project": "p1"}, agent=agent)
        source.say(incoming, "Done.")
        agent.work.send.assert_called_once_with("pm", "Done.", "job:j1", kind="note", project_id="p1")
        #-- a person outside the platform: the thread they set it in
        lark = mock.Mock()
        agent.sources = {"lark": lark}
        source, incoming = self.due({"provider": "lark", "account": "ou_9"}, {"what": "x", "thread": {"larkThread": {"chatId": "oc", "rootId": "om"}}}, agent=agent)
        source.say(incoming, "Done.")
        lark.post_in_thread.assert_called_once_with({"chatId": "oc", "rootId": "om"}, "Done.")
        source, incoming = self.due({"provider": "lark", "account": "ou_9"}, {"what": "x"}, agent=agent)
        with self.assertRaises(ValueError):
            source.say(incoming, "Done.")

    def test_a_new_message_on_a_chat_app_is_kept_as_an_answer_in_the_conversation(self) -> None:
        agent = fake_agent()
        agent.channels.get.return_value = True
        slack_source = SlackSource(agent)
        with mock.patch.object(sources.slack, "post", return_value="9.0") as posted:
            slack_source.post_new({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Report.", "job:j1")
        self.assertEqual(posted.call_args.args, ("xoxb-1", "C1", None, "Report."))
        agent.channels.queue.answered.assert_called_once_with("c1", "C1:9.0", "job:j1")
        #-- a reply in its thread goes on with the job's conversation
        agent.channels.queue.conversation_of.side_effect = lambda app, message: "job:j1" if (app, message) == ("c1", "C1:9.0") else ""
        incoming = slack_source.incoming(slack_item(ts="9.5", threadTs="9.0"))
        self.assertEqual(incoming.thread, "job:j1")
        agent = fake_agent()
        agent.channels.get.return_value = True
        with mock.patch.object(sources.lark, "send", return_value="om_9") as sent:
            LarkSource(agent).post_new({"chatId": "oc_1", "rootId": "om_1", "connector": "c2"}, "Report.", "job:j1")
        self.assertEqual(sent.call_args.args, ("https://open.larksuite.com", "t-1", "oc_1", "Report."))
        agent.channels.queue.answered.assert_called_once_with("c2", "oc_1:om_9", "job:j1")

    def test_the_run_is_told_where_its_reply_goes(self) -> None:
        #-- told, so it never tries to send it itself (a summary once arrived on Telegram saying it couldn't be sent there)
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        agent.work.reach_of.return_value = ("telegram", {"chatId": "42", "rootId": "1"})
        source, incoming = self.due({"userId": "u-owner"}, agent=agent)
        note = source.message_note(incoming)
        self.assertIn("delivered to the tenant owner, who set this job, as a message in their Telegram chat with you", note)
        self.assertIn("never send it yourself with a post tool", note)
        agent.work.reach_of.return_value = ("console", {})
        self.assertIn("in the console chat", source.message_note(incoming))
        agent.work.name_of.return_value = "Nathan"
        source, incoming = self.due({"agentId": "pm"}, agent=agent)
        self.assertIn("goes to Nathan, who set this job, on the platform", source.message_note(incoming))
        source, incoming = self.due({"provider": "lark", "account": "ou_9"}, {"what": "x", "thread": {"larkThread": {"chatId": "oc", "rootId": "om"}}}, agent=agent)
        self.assertIn("in the Lark thread they set it in", source.message_note(incoming))
        source, incoming = self.due({"agentId": "a1"}, agent=agent)
        self.assertIn("nobody reads your reply", source.message_note(incoming))

    def test_a_runs_question_to_a_teammate_is_answered_to_the_giver_later(self) -> None:
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        source, incoming = self.due({"agentId": "pm"}, {"what": "ask Lisa for the numbers", "project": "p1"}, agent=agent)
        origin = source.origin(incoming)
        source.answer_at(origin, "Lisa: 42.")
        agent.work.send.assert_called_once_with("pm", "Lisa: 42.", "job:j1", kind="note", project_id="p1")

    def test_work_a_run_takes_on_is_given_by_the_jobs_giver(self) -> None:
        source, incoming = self.due({"userId": "u-owner"})
        self.assertEqual((source.task_thread(incoming), source.giver(incoming)), ({"fromJobId": "j1"}, {}))
        source, incoming = self.due({"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"},
                                    {"what": "x", "thread": {"slackThread": {"channel": "C1", "threadTs": "1.0"}}})
        self.assertEqual(source.task_thread(incoming), {"slackThread": {"channel": "C1", "threadTs": "1.0"}})
        self.assertEqual(source.giver(incoming), {"giver": {"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"}})

    def test_a_failed_run_is_said_and_given_up_and_no_job_is_set_from_a_run(self) -> None:
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        agent.work.reach_of.return_value = ("console", {})
        source, incoming = self.due({"userId": "u-owner"}, agent=agent)
        self.assertEqual(source.failed(incoming), 3)
        self.assertIn("didn't run", agent.keys.seal_json.call_args.args[0]["text"])
        self.assertFalse(source.jobs_set_here)
        self.assertTrue(SlackSource(agent).jobs_set_here)

    def test_a_check_job_the_agent_set_on_itself(self) -> None:
        agent = fake_agent(pause_job=mock.Mock(), sources={})
        agent.work.member.return_value = None
        source = JobSource(agent)
        job = Job.of({"id": "j2", "cron": "*/15 * * * *", "timezone": "UTC", "giver": {"agentId": "a1"}, "content": {}, "createdAt": 1, "taskId": "t1"})
        incoming = source.incoming({"job": job, "slot": 1_764_900_000_000, "opened": {"what": "Check run 42 of acme/shop", "task": "t1"}})
        self.assertIn("checks on your task t1", incoming.text)
        self.assertIn("cancel it (cancel_job)", incoming.text)
        #-- trusted as itself, never paused for not being on the team list
        sender = source.prove(incoming)
        self.assertTrue(sender.trusted)
        agent.pause_job.assert_not_called()
        #-- there is no one to tell: what it found is acted on in the run
        source.say(incoming, "Still running.")
        agent.work.send.assert_not_called()
        agent.platform.call.assert_not_called()
        #-- its run may cancel it; any other message has no job of its own
        self.assertEqual(source.own_job(incoming), "j2")
        self.assertEqual(SlackSource(agent).own_job(SlackSource(agent).incoming(slack_item())), "")

    def test_who_sets_a_job_from_each_source(self) -> None:
        agent = fake_agent(owner={"id": "u-owner", "emails": []})
        console = Incoming(id="m", provider="internal", place="", thread="", text="", sent_at=0, account="u-owner", raw={"message": {"fromUserId": "u-owner"}})
        self.assertEqual(InternalSource(agent).job_giver(console), {"userId": "u-owner"})
        note = Incoming(id="n", provider="internal", place="", thread="", text="", sent_at=0, account="pm", raw={"message": {"fromAgentId": "pm"}})
        self.assertEqual(InternalSource(agent).job_giver(note), {"agentId": "pm"})
        slack = SlackSource(agent).incoming(slack_item())
        slack.sender = identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")
        self.assertEqual(SlackSource(agent).job_giver(slack), {"provider": "slack", "account": "U9", "email": "hanny@kmc.vn"})
        slack.sender = identity.Sender("slack", "thong@tamidi.com", "U1", "trusted", owner=True)
        self.assertEqual(SlackSource(agent).job_giver(slack), {"userId": "u-owner"})

if __name__ == "__main__":
    unittest.main()


class TeamChatTest(unittest.TestCase):
    """A project's team chat (design/focus-mode-plan.md §5)."""

    TEAM = {"members": [{"id": "a1", "name": "Lisa", "role": "SECRETARY"}, {"id": "pm", "name": "Nathan", "role": "PROJECT_MANAGER"},
                        {"id": "e1", "name": "Minh", "role": "ENGINEER"}, {"id": "e2", "name": "Minh Anh", "role": "ENGINEER"},
                        {"id": "x", "name": "Other", "role": "ENGINEER"}]}

    def agent(self, me: str = "a1") -> SimpleNamespace:
        agent = fake_agent()
        agent.config["agentId"] = me
        agent.work.team.return_value = self.TEAM
        agent.work.knowledge_readers.return_value = ["a1", "pm", "e1", "e2"]
        agent.work.name_of.side_effect = lambda agent_id: next((m["name"] for m in self.TEAM["members"] if m["id"] == agent_id), "the owner")
        agent.work.member.side_effect = lambda agent_id: next((m for m in self.TEAM["members"] if m["id"] == agent_id), None)
        agent.work.seal.return_value = {"sealed": 1}
        agent.platform.call.return_value = {"messages": []}
        return agent

    def message(self, **extra) -> dict:
        return {"id": "m1", "threadKey": "team:p1", "fromUserId": "u-owner", "toAgentIds": ["pm"], "projectId": "p1", "dedupeKey": "d", "envelope": {}, "createdAt": 5000, **extra}

    def test_it_claims_team_threads_and_the_internal_source_leaves_them(self) -> None:
        agent = self.agent()
        agent.keys.open_json.return_value = {"text": "hi"}
        self.assertTrue(TeamSource(agent).claims(self.message()))
        self.assertFalse(TeamSource(agent).claims(self.message(threadKey="console:a1")))
        self.assertFalse(InternalSource(agent).claims(self.message(fromUserId=None, fromAgentId="pm")))

    def test_a_message_without_mentions_is_for_the_pm(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "how is it going?"}
        incoming = TeamSource(agent).incoming({"message": self.message(), "leaseToken": "L"})
        self.assertEqual((incoming.provider, incoming.place, incoming.thread, incoming.group, incoming.mentions_me), ("team", "team:p1", "team:p1", True, True))
        self.assertEqual(TeamSource(agent).fixed_project(incoming), "p1")

    def test_mentioned_or_not(self) -> None:
        agent = self.agent("e1")
        agent.keys.open_json.return_value = {"text": "@Minh look"}
        source = TeamSource(agent)
        self.assertTrue(source.incoming(self.message(toAgentIds=["e1"], mentionAgentIds=["e1"])).mentions_me)
        self.assertFalse(source.incoming(self.message(toAgentIds=["e2"], mentionAgentIds=["e2"])).mentions_me)

    def test_what_was_said_before_comes_as_a_note(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.side_effect = lambda envelope, context: {"text": envelope.get("t", "now")}
        agent.platform.call.return_value = {"messages": [
            {"id": "m0", "threadKey": "team:p1", "fromAgentId": "e1", "toAgentIds": [], "dedupeKey": "d0", "envelope": {"t": "build is green"}, "createdAt": 4000},
            {"id": "m1", "threadKey": "team:p1", "fromUserId": "u-owner", "toAgentIds": ["pm"], "dedupeKey": "d", "envelope": {"t": "now"}, "createdAt": 5000},
        ]}
        incoming = TeamSource(agent).incoming(self.message(envelope={"t": "ship it?"}))
        self.assertEqual(incoming.text, "ship it?")
        self.assertEqual(incoming.notes, ["What was said in the team chat just before it, oldest first:\nMinh: build is green"])

    def test_people_are_proven_by_the_console_and_agents_by_the_platform(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "hi"}
        source = TeamSource(agent)
        owner = source.prove(source.incoming(self.message()))
        self.assertTrue(owner.owner and owner.trusted)
        self.assertFalse(source.prove(source.incoming(self.message(fromUserId="u-2"))).trusted)
        teammate = source.incoming(self.message(fromUserId=None, fromAgentId="e1"))
        self.assertTrue(source.prove(teammate).trusted and teammate.from_agent)

    def test_a_reply_mentions_by_name_longest_first_and_goes_back_to_the_agent_it_answers(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "status?"}
        source = TeamSource(agent)
        source.say(source.incoming(self.message(fromUserId=None, fromAgentId="a1")), "@Minh Anh please fix it, and @Other too; @Nathan noted")
        _, path, body = agent.platform.call.call_args.args
        self.assertEqual(path, "/agent-runtime/relay/send")
        #-- Other isn't on the project, Nathan is the writer: neither is mentioned
        self.assertEqual(body["mentionAgentIds"], ["e2"])
        self.assertEqual(body["toAgentIds"], ["e2", "a1"])
        self.assertEqual((body["threadKey"], body["projectId"], body["toOwner"], body["dedupeKey"]), ("team:p1", "p1", True, "reply-m1"))
        agent.work.seal.assert_called_once_with({"text": "@Minh Anh please fix it, and @Other too; @Nathan noted"}, "t/relay/team:p1/reply-m1", ["a1", "pm", "e1", "e2"])

    def test_a_reply_to_a_person_goes_to_no_agent_unless_it_mentions_one(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "status?"}
        source = TeamSource(agent)
        source.say(source.incoming(self.message()), "On track. Email me@x.com")
        body = agent.platform.call.call_args.args[2]
        self.assertEqual(body["toAgentIds"], [])
        self.assertNotIn("mentionAgentIds", body)

    def test_follow_ups_are_only_the_messages_that_came_to_it(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "and"}
        source = TeamSource(agent)
        source.seen["team:p1"] = 1000
        agent.platform.call.return_value = {"messages": [self.message(id="m2", createdAt=2000), self.message(id="m3", toAgentIds=["e1"], createdAt=3000)]}
        self.assertEqual([item.id for item in source.follow_ups({"team:p1", "console:pm"})], ["m2"])

    def test_typing_shows_in_the_team_chat(self) -> None:
        agent = self.agent("pm")
        agent.keys.open_json.return_value = {"text": "hi"}
        source = TeamSource(agent)
        incoming = source.incoming(self.message())
        agent.platform.call.reset_mock()
        with mock.patch("agent_runtime.sources.threading.Thread") as thread:
            source.typing(True, incoming)
            thread.call_args.kwargs["target"]()
        agent.platform.call.assert_called_once_with("POST", "/agent-runtime/chat/typing", {"typing": True, "threadKey": "team:p1"}, timeout=10, retry=False)
