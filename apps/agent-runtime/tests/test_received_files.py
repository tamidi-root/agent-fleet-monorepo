"""Files sent to the agent: what each app's listener keeps to download them, the download through the app it came in
on (Slack's url_private_download, Lark's message resources, Telegram's getFile), the console's sealed uploads beside
them, and the turn that sees them, has them in its folder, and is told when one couldn't be opened."""

import io
import json
import os
import tempfile
import unittest
import urllib.error
from types import SimpleNamespace
from unittest import mock

from agent_runtime import lark, main, slack
from agent_runtime.channels import Channels
from agent_runtime.lark_bot import file_refs as lark_refs
from agent_runtime.llm import Attachment
from agent_runtime.slack_bot import file_refs as slack_refs
from agent_runtime.sources import SlackSource
from agent_runtime.telegram_bot import file_refs as telegram_refs
from agent_runtime.turn import save_attachments
from agent_runtime.uploads import MAX_FILES, media_type

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20


class Response(io.BytesIO):
    def __init__(self, data: bytes, kind: str) -> None:
        super().__init__(data)
        self.headers = {"content-type": kind}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class RefsTest(unittest.TestCase):
    def test_slack_keeps_the_files_it_holds(self) -> None:
        files = [
            {"name": "plan.pdf", "mimetype": "application/pdf", "size": 10, "url_private_download": "https://files.slack.com/plan.pdf"},
            {"name": "link", "mode": "external", "url_private_download": "https://elsewhere"},
            {"name": "old", "mode": "hidden_by_limit", "url_private_download": "https://files.slack.com/old"},
        ]
        self.assertEqual(slack_refs(files), [{"name": "plan.pdf", "type": "application/pdf", "size": 10, "url": "https://files.slack.com/plan.pdf"}])

    def test_lark_keeps_an_image_a_file_and_a_posts_images(self) -> None:
        self.assertEqual(lark_refs("image", json.dumps({"image_key": "img_1"}), "om_1"),
                         [{"name": "image", "type": "", "messageId": "om_1", "key": "img_1", "kind": "image"}])
        self.assertEqual(lark_refs("file", json.dumps({"file_key": "file_1", "file_name": "a.xlsx"}), "om_2")[0]["kind"], "file")
        post = {"title": "", "content": [[{"tag": "at", "user_id": "@_user_1"}, {"tag": "text", "text": "see"}], [{"tag": "img", "image_key": "img_2"}]]}
        self.assertEqual([ref["key"] for ref in lark_refs("post", json.dumps(post), "om_3")], ["img_2"])
        self.assertEqual(lark_refs("text", json.dumps({"text": "hi"}), "om_4"), [])

    def test_telegram_keeps_a_photo_at_its_largest_and_a_document(self) -> None:
        photo = {"photo": [{"file_id": "small", "file_size": 1}, {"file_id": "large", "file_size": 9}]}
        self.assertEqual(telegram_refs(photo), [{"name": "photo.jpg", "type": "", "size": 9, "fileId": "large"}])
        document = {"document": {"file_id": "d1", "file_name": "q.pdf", "mime_type": "application/pdf"}, "animation": {"file_id": "x"}}
        self.assertEqual(telegram_refs(document)[0]["fileId"], "d1")
        self.assertEqual(telegram_refs({"text": "hi"}), [])

    def test_an_apps_message_carries_its_files_marked_with_the_app(self) -> None:
        source = SlackSource(SimpleNamespace())
        refs = [{"name": f"{index}.png", "url": "u"} for index in range(MAX_FILES + 2)]
        attachments = source.attachments({"connector": "app1", "fileRefs": refs})
        self.assertEqual(len(attachments), MAX_FILES)
        self.assertEqual((attachments[0]["source"], attachments[0]["connector"]), ("slack", "app1"))


class DownloadTest(unittest.TestCase):
    def test_slack_sends_its_sign_in_page_without_files_read(self) -> None:
        with mock.patch("urllib.request.urlopen", return_value=Response(b"<html>", "text/html; charset=utf-8")):
            with self.assertRaisesRegex(slack.SlackError, "files:read"):
                slack.download("xoxb", "https://files.slack.com/a", 100)
        with mock.patch("urllib.request.urlopen", return_value=Response(PNG, "image/png")):
            self.assertEqual(slack.download("xoxb", "https://files.slack.com/a", 100), PNG)

    def test_the_slack_token_goes_to_slacks_file_host_only(self) -> None:
        with mock.patch("urllib.request.urlopen") as urlopen:
            with self.assertRaisesRegex(slack.SlackError, "file host"):
                slack.download("xoxb", "https://evil.example/files.slack.com/a", 100)
        urlopen.assert_not_called()

    def test_lark_answers_an_error_as_json(self) -> None:
        with mock.patch("urllib.request.urlopen", return_value=Response(b'{"code":99991672,"msg":"no permission"}', "application/json")):
            with self.assertRaisesRegex(lark.LarkError, "no permission"):
                lark.download("https://open.larksuite.com", "t", "om_1", "img_1", "image", 100)
        error = urllib.error.HTTPError("u", 400, "bad", {}, io.BytesIO(b'{"code":234003,"msg":"file not found"}'))
        with mock.patch("urllib.request.urlopen", side_effect=error):
            with self.assertRaisesRegex(lark.LarkError, "file not found"):
                lark.download("https://open.larksuite.com", "t", "om_1", "img_1", "image", 100)

    def test_too_large_is_refused(self) -> None:
        with mock.patch("urllib.request.urlopen", return_value=Response(b"x" * 11, "application/pdf")):
            with self.assertRaisesRegex(slack.SlackError, "too large"):
                slack.download("xoxb", "https://files.slack.com/a", 10)

    def test_each_app_downloads_with_its_own_credentials(self) -> None:
        channels = Channels.__new__(Channels)
        channels.slack_token = mock.Mock(return_value="xoxb")
        channels.lark_client = mock.Mock(return_value=("https://open.larksuite.com", "t"))
        channels.telegram_token = mock.Mock(return_value="123:AA")
        with mock.patch.object(slack, "download", return_value=b"s") as slack_download, \
                mock.patch.object(lark, "download", return_value=b"l") as lark_download, \
                mock.patch("agent_runtime.telegram.download", return_value=b"t") as telegram_download:
            self.assertEqual(channels.download({"source": "slack", "connector": "a", "url": "u"}), b"s")
            self.assertEqual(channels.download({"source": "lark", "connector": "b", "messageId": "om", "key": "k", "kind": "image"}), b"l")
            self.assertEqual(channels.download({"source": "telegram", "connector": "c", "fileId": "f"}), b"t")
        slack_download.assert_called_once_with("xoxb", "u", mock.ANY)
        self.assertEqual(lark_download.call_args.args[:5], ("https://open.larksuite.com", "t", "om", "k", "image"))
        telegram_download.assert_called_once_with("123:AA", "f")
        with self.assertRaisesRegex(ValueError, "too large"):
            channels.download({"source": "slack", "connector": "a", "url": "u", "size": 21 * 1024 * 1024})

    def test_a_received_file_is_opened_and_a_failure_said(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.channels = mock.Mock()
        agent.channels.download.side_effect = [PNG, slack.SlackError("file: no access (the app needs the bot scope files:read)")]
        problems: list[str] = []
        opened = agent.files_for_model([{"name": "shot", "source": "slack"}, {"name": "plan.pdf", "source": "slack"}], problems)
        self.assertEqual([(file.name, file.media_type) for file in opened], [("shot", "image/png")])
        self.assertEqual(problems, ["plan.pdf: file: no access (the app needs the bot scope files:read)"])


    def test_another_agents_file_is_fetched_through_its_message_the_consoles_from_this_agents_folder(self) -> None:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        from agent_runtime.tasks import b64url_text

        key, nonce = AESGCM.generate_key(bit_length=256), os.urandom(12)
        cipher = AESGCM(key).encrypt(nonce, b"# Traceability\n", None)
        agent = main.Agent.__new__(main.Agent)
        agent.platform = mock.Mock()
        agent.platform.call.return_value = {"url": "https://s3/x"}
        ref = {"name": "spec.md", "type": "text/markdown", "objectKey": "chat/abc", "key": b64url_text(key), "nonce": b64url_text(nonce)}
        with mock.patch.object(main.Platform, "get_bytes", return_value=cipher):
            opened = agent.files_for_model([{**ref, "relay": "r1"}, ref])
        self.assertEqual([file.data for file in opened], [b"# Traceability\n"] * 2)
        self.assertEqual([call.args[1:] for call in agent.platform.call.call_args_list], [
            ("/agent-runtime/relay/messages/r1/file-url", {"objectKey": "chat/abc"}),
            ("/agent-runtime/memory/download-url", {"key": "chat/abc"}),
        ])


class TypeAndFolderTest(unittest.TestCase):
    def test_the_type_by_content_then_the_app_then_the_name(self) -> None:
        self.assertEqual(media_type(PNG, "image"), "image/png")
        self.assertEqual(media_type(b"%PDF", "q", "application/pdf"), "application/pdf")
        self.assertEqual(media_type(b"%PDF", "q.pdf"), "application/pdf")
        self.assertEqual(media_type(b"?", "q"), "application/octet-stream")

    def test_files_are_saved_under_safe_distinct_names(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            files = [Attachment("../plan.pdf", "application/pdf", b"1"), Attachment("plan.pdf", "application/pdf", b"2"), Attachment("..", "x", b"3"), Attachment("image", "image/png", PNG)]
            saved = save_attachments(files, os.path.join(folder, "attachments"))
            self.assertEqual(saved, ["attachments/plan.pdf", "attachments/plan-2.pdf", "attachments/file", "attachments/image.png"])
            with open(os.path.join(folder, "attachments", "plan-2.pdf"), "rb") as handle:
                self.assertEqual(handle.read(), b"2")


if __name__ == "__main__":
    unittest.main()
