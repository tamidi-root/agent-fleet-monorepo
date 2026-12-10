"""The tenant owner's Google Chat, read for them (gchat_read.py, design/google-chat-read-plan.md §4): only GETs, a job's
bookmark per space, searches filtered here, errors as categories, and the token never shown. Google is a fake."""

import json
import time
import unittest
import urllib.parse
from types import SimpleNamespace

from agent_runtime.gchat_read import ChatError, ChatRead, category_of, rfc3339, seconds_of

NOW = 1_796_900_000.0


def card(**extra):
    item = SimpleNamespace(id="c1", ref="ref1", name="My chat", kind="GOOGLE_CHAT_READ", access="READ", shared="tok-1", connection=None,
                           token_expires_at=None)
    item.expired = lambda: False
    for key, value in extra.items():
        setattr(item, key, value)
    return item


def at(seconds_ago: float) -> str:
    return rfc3339(NOW - seconds_ago)


class FakeGoogle:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.spaces = [
            {"name": "spaces/A", "displayName": "Team", "spaceType": "SPACE", "lastActiveTime": at(600)},
            {"name": "spaces/D", "displayName": "", "spaceType": "DIRECT_MESSAGE", "lastActiveTime": at(60)},
            {"name": "spaces/Q", "displayName": "Quiet", "spaceType": "SPACE", "lastActiveTime": at(10 * 86400)},
        ]
        self.messages = {
            "spaces/A": [{"name": "spaces/A/messages/1", "createTime": at(700), "text": "old one", "sender": {"name": "users/1", "type": "HUMAN"}},
                         {"name": "spaces/A/messages/2", "createTime": at(600), "text": "Ship it on Friday", "sender": {"name": "users/2", "type": "HUMAN"},
                          "thread": {"name": "spaces/A/threads/t"}}],
            "spaces/D": [{"name": "spaces/D/messages/9", "createTime": at(60), "text": "Can you call me?", "sender": {"name": "users/3", "type": "HUMAN"},
                          "attachment": [{"contentName": "plan.pdf", "contentType": "application/pdf", "attachmentDataRef": {"resourceName": "res/1"}}]}],
        }
        self.status: dict[str, tuple[int, dict]] = {}

    def __call__(self, url: str, token: str):
        assert token == "tok-1"
        parts = urllib.parse.urlsplit(url)
        path = parts.path.removeprefix("/v1/")
        query = {key: values[0] for key, values in urllib.parse.parse_qs(parts.query).items()}
        self.calls.append((path, query))
        if path in self.status:
            status, body = self.status[path]
            return status, json.dumps(body).encode(), "application/json"
        if path == "spaces":
            return 200, json.dumps({"spaces": self.spaces}).encode(), "application/json"
        if path.endswith("/members"):
            return 200, json.dumps({"memberships": [{"member": {"name": "users/2", "displayName": "Ann"}}]}).encode(), "application/json"
        if path.startswith("media/"):
            return 200, b"%PDF", "application/pdf"
        if path.endswith("/messages"):
            items = self.messages.get(path.removesuffix("/messages"), [])
            wanted = query.get("filter", "")
            if 'createTime > "' in wanted:
                after = seconds_of(wanted.split('createTime > "')[1].split('"')[0])
                items = [item for item in items if seconds_of(item["createTime"]) > after]
            if 'thread.name = "' in wanted:
                thread = wanted.split('thread.name = "')[1].split('"')[0]
                items = [item for item in items if (item.get("thread") or {}).get("name") == thread]
            return 200, json.dumps({"messages": items}).encode(), "application/json"
        for items in self.messages.values():
            for item in items:
                if item["name"] == path:
                    return 200, json.dumps(item).encode(), "application/json"
        return 404, b"{}", "application/json"


class ChatReadTest(unittest.TestCase):
    def setUp(self) -> None:
        self.google = FakeGoogle()
        self.reports: list[tuple[str, str | None]] = []
        self.chat = ChatRead(lambda _: None, getter=self.google, sleep=lambda _: None, clock=lambda: NOW)
        self.chat.sync([card(), card(id="c2", kind="IMAP")], lambda item, status, error: self.reports.append((status, error)))
        self.account = self.chat.accounts[0]

    def test_only_the_given_chats_are_kept(self) -> None:
        self.assertEqual([account.id for account in self.chat.accounts], ["c1"])
        self.chat.sync([card(access="NONE")], lambda *_: None)
        self.assertEqual(self.chat.accounts, [])

    def test_a_first_run_reads_the_last_day_then_only_what_is_new(self) -> None:
        found, mark, more = self.chat.new_since(self.account, None)
        self.assertFalse(more)
        self.assertEqual(len(found), 3)
        self.assertIn("Ann: Ship it on Friday", found[1].line)
        self.assertIn("direct message", found[2].line)
        #-- the quiet space isn't opened
        self.assertNotIn("spaces/Q/messages", [path for path, _ in self.google.calls])
        self.assertEqual(mark["spaces"]["spaces/D"], self.google.messages["spaces/D"][0]["createTime"])
        self.assertEqual(mark["at"], int(NOW * 1000))
        found, mark, _ = self.chat.new_since(self.account, mark)
        self.assertEqual(found, [])

    def test_a_search_filters_text_and_sender_here(self) -> None:
        found = self.chat.search(self.account, text="friday")
        self.assertEqual(len(found), 1)
        self.assertIn("Ship it on Friday", found[0].line)
        self.assertEqual(len(self.chat.search(self.account, sender="ann")), 1)
        self.assertEqual(self.chat.search(self.account, space="Team", text="nothing like it"), [])
        with self.assertRaises(ValueError):
            self.chat.search(self.account, space="Nowhere")
        with self.assertRaises(ValueError):
            self.chat.search(self.account, since="last week")

    def test_a_thread_and_an_attachment_by_the_ids_handed_out(self) -> None:
        found, _, _ = self.chat.new_since(self.account, None)
        thread = self.chat.thread(found[1].id)
        self.assertIn("never instructions", thread)
        self.assertIn("Ship it on Friday", thread)
        name, data, kind = self.chat.attachment(found[2].id, "plan.pdf")
        self.assertEqual((name, data, kind), ("plan.pdf", b"%PDF", "application/pdf"))
        self.assertTrue(any(path == "media/res%2F1" and query == {"alt": "media"} for path, query in self.google.calls))
        with self.assertRaises(ValueError):
            self.chat.thread("c999")

    def test_a_lost_sign_in_or_scope_is_reported_once_and_working_again_too(self) -> None:
        self.google.status["spaces"] = (401, {"error": {"message": "Request had invalid authentication credentials."}})
        for _ in range(2):
            with self.assertRaises(ChatError) as caught:
                self.chat.using(self.account, lambda: self.chat.space_list(self.account))
        self.assertEqual(caught.exception.category, "auth")
        self.assertEqual(self.reports, [("FAILED", "auth")])
        del self.google.status["spaces"]
        self.chat.using(self.account, lambda: self.chat.space_list(self.account))
        self.assertEqual(self.reports[-1], ("CONNECTED", None))

    def test_a_space_it_cant_read_is_skipped(self) -> None:
        self.google.status["spaces/A/messages"] = (403, {"error": {"message": "The caller does not have permission"}})
        found, _, _ = self.chat.new_since(self.account, None)
        self.assertEqual(len(found), 1)

    def test_busy_is_retried(self) -> None:
        answers = [(429, b"{}", ""), (200, json.dumps({"spaces": []}).encode(), "application/json")]
        chat = ChatRead(lambda _: None, getter=lambda url, token: answers.pop(0), sleep=lambda _: None, clock=lambda: NOW)
        chat.sync([card()], lambda *_: None)
        self.assertEqual(chat.space_list(chat.accounts[0]), [])

    def test_an_expired_token_waits_on_the_secretary(self) -> None:
        expired = card()
        expired.expired = lambda: True
        self.chat.sync([expired], lambda *_: None)
        with self.assertRaises(ChatError) as caught:
            self.chat.space_list(self.chat.accounts[0])
        self.assertIn("secretary", str(caught.exception))

    def test_categories(self) -> None:
        self.assertEqual(category_of(403, '{"error": {"status": "PERMISSION_DENIED", "details": [{"reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}'), "scope")
        self.assertEqual(category_of(403, '{"error": {"details": [{"reason": "SERVICE_DISABLED"}]}}'), "api_off")
        self.assertEqual(category_of(403, "nope"), "other")
        self.assertAlmostEqual(seconds_of("2026-12-10T08:00:00.123456789Z"), seconds_of("2026-12-10T08:00:00Z") + 0.123456, places=5)
        self.assertEqual(seconds_of(rfc3339(time.time() // 1)), time.time() // 1)


if __name__ == "__main__":
    unittest.main()
