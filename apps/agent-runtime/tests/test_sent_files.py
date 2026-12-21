"""Files sent with a chat message (docs/agent-git-access-plan.md §3 step 5, §4): up to 5 images, text, PDF, Word (.docx) or
Excel (.xlsx) files, checked by their content before anything is sent, then uploaded the way each app takes them: Slack's
upload into the thread, Lark's image or file upload and a reply, Telegram's photo, album or document, Google Chat's
attachment upload."""

import io
import json
import os
import tempfile
import unittest
import zipfile
from types import SimpleNamespace
from unittest import mock

from agent_runtime import gchat, lark, slack, telegram
from agent_runtime.channels import Channel, Channels
from agent_runtime.sources import GoogleChatSource, Incoming, LarkSource, SlackSource, TelegramSource
from agent_runtime.uploads import MAX_SENT, SentFile, multipart, read_files, sendable

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20
JPEG = b"\xff\xd8\xff" + b"0" * 20
PDF = b"%PDF-1.7\n" + b"0" * 20
MARKDOWN = "# Hướng dẫn thêm công thức\n\n1. Mở ERP\n".encode()
DOCX_KIND = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX_KIND = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def office(part: str) -> bytes:
    """A zip with the part that says which Office file it is."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr(part, "<x/>")
    return out.getvalue()


DOCX = office("word/document.xml")
XLSX = office("xl/workbook.xml")


class Files:
    def __init__(self, test: unittest.TestCase) -> None:
        folder = tempfile.TemporaryDirectory()
        test.addCleanup(folder.cleanup)
        self.root = folder.name

    def write(self, name: str, data: bytes) -> str:
        path = os.path.join(self.root, name)
        with open(path, "wb") as handle:
            handle.write(data)
        return path


class ReadFilesTest(unittest.TestCase):
    def test_images_by_their_content(self) -> None:
        files = Files(self)
        read = read_files([files.write("staging-login.png", PNG), files.write("prod.jpeg", JPEG)])
        self.assertEqual([(file.name, file.kind, file.image) for file in read],
                         [("staging-login.png", "image/png", True), ("prod.jpg", "image/jpeg", True)])
        self.assertEqual(read_files(None), [])

    def test_text_pdf_word_and_excel_go_as_documents(self) -> None:
        files = Files(self)
        read = read_files([files.write("huong-dan.md", MARKDOWN), files.write("notes.txt", b"plain"), files.write("report.pdf", PDF),
                           files.write("guide.docx", DOCX), files.write("stock.xlsx", XLSX)])
        self.assertEqual([(file.name, file.kind, file.image) for file in read], [
            ("huong-dan.md", "text/markdown", False), ("notes.txt", "text/plain", False), ("report.pdf", "application/pdf", False),
            ("guide.docx", DOCX_KIND, False), ("stock.xlsx", XLSX_KIND, False)])
        self.assertEqual(read[0].data, MARKDOWN)

    def test_a_relative_path_is_in_the_working_folder(self) -> None:
        files = Files(self)
        files.write("guide.md", MARKDOWN)
        self.assertEqual([file.name for file in read_files(["guide.md"], files.root)], ["guide.md"])

    def test_the_name_says_what_it_is(self) -> None:
        files = Files(self)
        read = read_files([files.write("export", PDF), files.write("guide.zip", DOCX), files.write("notes", b"text")])
        self.assertEqual([file.name for file in read], ["export.pdf", "guide.docx", "notes"])

    def test_what_is_refused_before_anything_is_sent(self) -> None:
        files = Files(self)
        with self.assertRaisesRegex(ValueError, "at most 5"):
            read_files([files.write(f"{index}.png", PNG) for index in range(MAX_SENT + 1)])
        with self.assertRaisesRegex(ValueError, "can't be sent: only"):
            read_files([files.write("tool.bin", b"\x00\x01\x02binary")])
        with self.assertRaisesRegex(ValueError, "can't be sent"):
            read_files([files.write("archive.zip", office("other.txt"))])
        with self.assertRaisesRegex(ValueError, "can't be read"):
            read_files([os.path.join(files.root, "missing.png")])
        self.assertTrue(sendable(files.write("a.md", MARKDOWN)))
        self.assertFalse(sendable(files.write("b.bin", b"\x00")))

    def test_a_multipart_body(self) -> None:
        body, kind = multipart({"image_type": "message"}, [("image", SentFile("a.png", PNG, "image/png"))])
        boundary = kind.split("boundary=")[1]
        self.assertTrue(body.startswith(f"--{boundary}\r\n".encode()))
        self.assertIn(b'name="image_type"\r\n\r\nmessage\r\n', body)
        self.assertIn(b'name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n' + PNG + b"\r\n", body)
        self.assertTrue(body.endswith(f"--{boundary}--\r\n".encode()))


class Response:
    def __init__(self, body: bytes = b"{}") -> None:
        self.body = body

    def read(self, *_: object) -> bytes:
        return self.body

    def __enter__(self) -> "Response":
        return self

    def __exit__(self, *_: object) -> None:
        pass


IMAGES = [SentFile("a.png", PNG, "image/png"), SentFile("b.jpg", JPEG, "image/jpeg")]
GUIDE = SentFile("guide.md", MARKDOWN, "text/markdown")
REPORT = SentFile("report.pdf", PDF, "application/pdf")


class AppModulesTest(unittest.TestCase):
    def test_slack_uploads_into_the_thread(self) -> None:
        calls, sent = [], []

        def fake(method, token, params=None, timeout=10):
            calls.append((method, params))
            if method == "files.getUploadURLExternal":
                return {"ok": True, "upload_url": f"https://files.slack.com/upload/{params['filename']}", "file_id": f"F{len(calls)}"}
            return {"ok": True}

        def opened(request, timeout=None):
            sent.append((request.full_url, request.data))
            return Response()

        with mock.patch.object(slack, "call", fake), mock.patch("urllib.request.urlopen", opened):
            slack.upload_files("xoxb-x", "C1", "1.0", [IMAGES[0], GUIDE])
        self.assertEqual(calls[0], ("files.getUploadURLExternal", {"filename": "a.png", "length": len(PNG)}))
        self.assertEqual(sent, [("https://files.slack.com/upload/a.png", PNG), ("https://files.slack.com/upload/guide.md", MARKDOWN)])
        method, params = calls[-1]
        self.assertEqual((method, params["channel_id"], params["thread_ts"]), ("files.completeUploadExternal", "C1", "1.0"))
        self.assertEqual(json.loads(params["files"]), [{"id": "F1", "title": "a.png"}, {"id": "F2", "title": "guide.md"}])

    def test_lark_uploads_an_image_or_a_file_then_replies_with_it(self) -> None:
        requests = []

        def opened(request, timeout=None):
            requests.append(request)
            if request.full_url.endswith("/im/v1/images"):
                return Response(json.dumps({"code": 0, "data": {"image_key": "img_1"}}).encode())
            if request.full_url.endswith("/im/v1/files"):
                return Response(json.dumps({"code": 0, "data": {"file_key": "file_1"}}).encode())
            return Response(json.dumps({"code": 0, "data": {"message_id": "om_2"}}).encode())

        with mock.patch("urllib.request.urlopen", opened):
            self.assertEqual(lark.reply_file("https://open.larksuite.com", "t-1", "om_1", IMAGES[0]), "om_2")
            lark.reply_file("https://open.larksuite.com", "t-1", "om_1", REPORT)
            lark.send_file("https://open.larksuite.com", "t-1", "oc_1", GUIDE)
        image_upload, image_reply, pdf_upload, pdf_reply, text_upload, text_send = requests
        self.assertIn(b"image_type", image_upload.data)
        self.assertEqual(image_reply.full_url, "https://open.larksuite.com/open-apis/im/v1/messages/om_1/reply")
        self.assertEqual(json.loads(image_reply.data), {"msg_type": "image", "content": json.dumps({"image_key": "img_1"})})
        self.assertIn(b'name="file_type"\r\n\r\npdf\r\n', pdf_upload.data)
        self.assertIn(b'name="file_name"\r\n\r\nreport.pdf\r\n', pdf_upload.data)
        self.assertEqual(json.loads(pdf_reply.data), {"msg_type": "file", "content": json.dumps({"file_key": "file_1"})})
        self.assertIn(b'name="file_type"\r\n\r\nstream\r\n', text_upload.data)
        self.assertEqual(text_send.full_url, "https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=chat_id")
        self.assertEqual(json.loads(text_send.data)["msg_type"], "file")

    def test_telegram_sends_one_photo_or_an_album_as_a_reply(self) -> None:
        with mock.patch.object(telegram, "call_form", return_value={"message_id": 21}) as sent:
            self.assertEqual(telegram.send_photos("1:t", "-1001", IMAGES[:1], "10", "5"), ["21"])
        method, fields, files = sent.call_args.args[1:]
        self.assertEqual((method, fields["chat_id"], fields["message_thread_id"], json.loads(fields["reply_parameters"])["message_id"]), ("sendPhoto", "-1001", "5", 10))
        self.assertEqual(files, [("photo", IMAGES[0])])
        with mock.patch.object(telegram, "call_form", return_value=[{"message_id": 22}, {"message_id": 23}]) as sent:
            self.assertEqual(telegram.send_photos("1:t", "42", IMAGES), ["22", "23"])
        method, fields, files = sent.call_args.args[1:]
        self.assertEqual(method, "sendMediaGroup")
        self.assertNotIn("reply_parameters", fields)
        self.assertEqual(json.loads(fields["media"]), [{"type": "photo", "media": "attach://photo0"}, {"type": "photo", "media": "attach://photo1"}])
        self.assertEqual([name for name, _ in files], ["photo0", "photo1"])

    def test_telegram_sends_documents_after_the_photos(self) -> None:
        with mock.patch.object(telegram, "call_form", side_effect=[{"message_id": 30}, {"message_id": 31}, {"message_id": 32}]) as sent:
            self.assertEqual(telegram.send_files("1:t", "-1001", [GUIDE, IMAGES[0], REPORT], "10", None), ["30", "31", "32"])
        methods = [(call.args[1], [name for name, _ in call.args[3]], call.args[3][0][1].name) for call in sent.call_args_list]
        self.assertEqual(methods, [("sendPhoto", ["photo"], "a.png"), ("sendDocument", ["document"], "guide.md"), ("sendDocument", ["document"], "report.pdf")])
        fields = sent.call_args_list[1].args[2]
        self.assertEqual((fields["chat_id"], json.loads(fields["reply_parameters"])["message_id"]), ("-1001", 10))
        self.assertNotIn("message_thread_id", fields)

    def test_google_chat_uploads_a_document_with_its_type(self) -> None:
        requests = []

        def answer(request, timeout):
            requests.append(request)
            return {"attachmentDataRef": {"resourceName": "r1"}}

        auth = mock.Mock()
        auth.token.return_value = "tok"
        with mock.patch.object(gchat, "_answer", answer):
            self.assertEqual(gchat.upload(auth, "spaces/AAA", REPORT), {"attachmentDataRef": {"resourceName": "r1"}})
        self.assertIn(b'{"filename": "report.pdf"}', requests[0].data)
        self.assertIn(b"content-type: application/pdf\r\n\r\n" + PDF, requests[0].data)


def agent() -> SimpleNamespace:
    channels = mock.Mock()
    channels.slack_token.return_value = "xoxb-1"
    channels.lark_client.return_value = ("https://open.larksuite.com", "t-1")
    channels.telegram_token.return_value = "1:t"
    channels.gchat_auth.return_value = "auth"
    return SimpleNamespace(channels=channels, log=lambda _: None, config={"agentId": "a1"})


class PostInThreadTest(unittest.TestCase):
    """A source's post_in_thread: the text, then the files in the same place."""

    files = [*IMAGES, GUIDE]

    def test_slack(self) -> None:
        with mock.patch.object(slack, "post") as posted, mock.patch.object(slack, "upload_files") as uploaded:
            SlackSource(agent()).post_in_thread({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Released.", files=self.files)
        posted.assert_called_once_with("xoxb-1", "C1", "1.0", "Released.")
        token, channel, thread, files = uploaded.call_args.args
        self.assertEqual((token, channel, thread, [file.name for file in files]), ("xoxb-1", "C1", "1.0", ["a.png", "b.jpg", "guide.md"]))
        #-- no files: the text only
        with mock.patch.object(slack, "post"), mock.patch.object(slack, "upload_files") as uploaded:
            SlackSource(agent()).post_in_thread({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Released.")
        uploaded.assert_not_called()

    def test_lark(self) -> None:
        with mock.patch.object(lark, "reply", return_value="om_2") as replied, mock.patch.object(lark, "reply_file") as sent:
            LarkSource(agent()).post_in_thread({"chatId": "oc_1", "rootId": "om_1", "connector": "c2"}, "Released.", files=self.files)
        self.assertEqual(replied.call_args.args[2:], ("om_1", "Released."))
        self.assertEqual([(call.args[2], call.args[3].name) for call in sent.call_args_list], [("om_1", "a.png"), ("om_1", "b.jpg"), ("om_1", "guide.md")])

    def test_telegram(self) -> None:
        source = TelegramSource(agent())
        with mock.patch.object(telegram, "send", return_value="15"), mock.patch.object(telegram, "send_files", return_value=["16", "17", "18"]) as sent:
            source.post_in_thread({"chatId": "-1001", "rootId": "10", "topicId": "5", "connector": "app1"}, "Released.", files=self.files)
        token, chat, files, reply_to, topic = sent.call_args.args
        self.assertEqual((token, chat, len(files), reply_to, topic), ("1:t", "-1001", 3, "10", "5"))
        #-- a reply to the files reaches the agent: they are part of the chain
        self.assertIn(mock.call("app1", "-1001:18", "10"), source.agent.channels.queue.link.call_args_list)

    def test_google_chat(self) -> None:
        with mock.patch.object(gchat, "upload", side_effect=[{"a": 1}, {"a": 2}, {"a": 3}]), mock.patch.object(gchat, "send", return_value=("m", "t")) as sent:
            GoogleChatSource(agent()).post_in_thread({"space": "spaces/AAA", "thread": "spaces/AAA/threads/T", "connector": "g1"}, "Released.", files=self.files)
        self.assertEqual(sent.call_args.args, ("auth", "spaces/AAA", "Released.", "spaces/AAA/threads/T", [{"a": 1}, {"a": 2}, {"a": 3}]))


def telegram_message(chat_type: str = "private") -> Incoming:
    place = {"chatId": "42" if chat_type == "private" else "-1001", "chatType": chat_type, "messageId": "7", "user": "42"}
    return Incoming(id="m1", provider="telegram", place=f"tg:{place['chatId']}", thread="tg:42", text="the guide?", sent_at=0,
                    account="42", raw={"place": place, "connector": "app1"})


class SayTest(unittest.TestCase):
    """A turn's reply, with its files: where the message was said."""

    def test_telegram_direct_chat(self) -> None:
        source = TelegramSource(agent())
        self.assertTrue(source.sends_files)
        with mock.patch.object(telegram, "send", return_value="8") as said, mock.patch.object(telegram, "send_files", return_value=["9"]) as sent:
            source.say(telegram_message(), "Here it is.", files=[GUIDE])
        self.assertEqual(said.call_args.args[1:3], ("42", "Here it is."))
        self.assertEqual(sent.call_args.args, ("1:t", "42", [GUIDE], None, None))

    def test_no_files_sends_the_text_only(self) -> None:
        with mock.patch.object(telegram, "send", return_value="8"), mock.patch.object(telegram, "send_files") as sent:
            TelegramSource(agent()).say(telegram_message(), "Hi.")
        sent.assert_not_called()


class PostToolTest(unittest.TestCase):
    """telegram_post with files: from the run's working folder; one that can't go stops the message."""

    def helpers(self, root: str) -> dict:
        app = Channel(id="c1", ref="app1", provider="telegram", scope="ALL", project_ids=[], secret={"botToken": "1:t"}, nonce="n")
        channels = Channels.__new__(Channels)
        channels.items = [app]
        channels.queue = mock.Mock()
        channels.of = lambda provider: [app] if provider == "telegram" else []
        channels.pick = lambda *_: app
        return {helper.name: helper for helper in channels.helpers(None, [], None, root)}

    def test_telegram_post_sends_the_files(self) -> None:
        files = Files(self)
        files.write("guide.md", MARKDOWN)
        post = self.helpers(files.root)["telegram_post"]
        self.assertIn("files", post.optional)
        with mock.patch.object(telegram, "send", return_value="5"), mock.patch.object(telegram, "send_files", return_value=["6"]) as sent:
            self.assertEqual(post.run({"chat": "42", "text": "Hướng dẫn", "files": ["guide.md"]}), "Sent (message 5), with guide.md.")
        self.assertEqual([file.name for file in sent.call_args.args[2]], ["guide.md"])
        with mock.patch.object(telegram, "send") as said:
            self.assertIn("can't be read", post.run({"chat": "42", "text": "x", "files": ["missing.md"]}))
        said.assert_not_called()


if __name__ == "__main__":
    unittest.main()
