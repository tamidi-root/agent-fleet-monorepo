"""Images in a thread message (docs/agent-git-access-plan.md §3 step 5, §4): up to 5 PNG or JPEG files, checked before
anything is sent, then uploaded the way each app takes them: Slack's upload into the thread, Lark's image upload and an
image reply, Telegram's photo or album as a reply."""

import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import lark, slack, telegram
from agent_runtime.sources import LarkSource, SlackSource, TelegramSource
from agent_runtime.uploads import MAX_IMAGES, Image, multipart, read_images

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20
JPEG = b"\xff\xd8\xff" + b"0" * 20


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


class ReadImagesTest(unittest.TestCase):
    def test_png_and_jpeg_by_their_content(self) -> None:
        files = Files(self)
        images = read_images([files.write("staging-login.png", PNG), files.write("prod.jpeg", JPEG)])
        self.assertEqual([(image.name, image.kind) for image in images], [("staging-login.png", "image/png"), ("prod.jpg", "image/jpeg")])
        self.assertEqual(read_images(None), [])

    def test_what_is_refused_before_anything_is_sent(self) -> None:
        files = Files(self)
        with self.assertRaisesRegex(ValueError, "at most 5"):
            read_images([files.write(f"{index}.png", PNG) for index in range(MAX_IMAGES + 1)])
        with self.assertRaisesRegex(ValueError, "isn't a PNG or JPEG"):
            read_images([files.write("notes.png", b"hello")])
        with self.assertRaisesRegex(ValueError, "can't be read"):
            read_images([os.path.join(files.root, "missing.png")])

    def test_a_multipart_body(self) -> None:
        body, kind = multipart({"image_type": "message"}, [("image", Image("a.png", PNG, "image/png"))])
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


class AppModulesTest(unittest.TestCase):
    images = [Image("a.png", PNG, "image/png"), Image("b.jpg", JPEG, "image/jpeg")]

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
            slack.upload_images("xoxb-x", "C1", "1.0", self.images)
        self.assertEqual(calls[0], ("files.getUploadURLExternal", {"filename": "a.png", "length": len(PNG)}))
        self.assertEqual(sent, [("https://files.slack.com/upload/a.png", PNG), ("https://files.slack.com/upload/b.jpg", JPEG)])
        method, params = calls[-1]
        self.assertEqual((method, params["channel_id"], params["thread_ts"]), ("files.completeUploadExternal", "C1", "1.0"))
        self.assertEqual(json.loads(params["files"]), [{"id": "F1", "title": "a.png"}, {"id": "F2", "title": "b.jpg"}])

    def test_lark_uploads_an_image_for_a_message_then_replies_with_it(self) -> None:
        requests = []

        def opened(request, timeout=None):
            requests.append(request)
            if request.full_url.endswith("/im/v1/images"):
                return Response(json.dumps({"code": 0, "data": {"image_key": "img_1"}}).encode())
            return Response(json.dumps({"code": 0, "data": {"message_id": "om_2"}}).encode())

        with mock.patch("urllib.request.urlopen", opened):
            key = lark.upload_image("https://open.larksuite.com", "t-1", self.images[0])
            lark.reply_image("https://open.larksuite.com", "t-1", "om_1", key)
        upload, reply = requests
        self.assertEqual(key, "img_1")
        self.assertTrue(upload.get_header("Content-type").startswith("multipart/form-data; boundary="))
        self.assertIn(b"image_type", upload.data)
        self.assertEqual(reply.full_url, "https://open.larksuite.com/open-apis/im/v1/messages/om_1/reply")
        self.assertEqual(json.loads(reply.data), {"msg_type": "image", "content": json.dumps({"image_key": "img_1"})})

    def test_telegram_sends_one_photo_or_an_album_as_a_reply(self) -> None:
        with mock.patch.object(telegram, "call_form", return_value={"message_id": 21}) as sent:
            self.assertEqual(telegram.send_photos("1:t", "-1001", self.images[:1], "10", "5"), ["21"])
        method, fields, files = sent.call_args.args[1:]
        self.assertEqual((method, fields["chat_id"], fields["message_thread_id"], json.loads(fields["reply_parameters"])["message_id"]), ("sendPhoto", "-1001", "5", 10))
        self.assertEqual(files, [("photo", self.images[0])])
        with mock.patch.object(telegram, "call_form", return_value=[{"message_id": 22}, {"message_id": 23}]) as sent:
            self.assertEqual(telegram.send_photos("1:t", "42", self.images), ["22", "23"])
        method, fields, files = sent.call_args.args[1:]
        self.assertEqual(method, "sendMediaGroup")
        self.assertNotIn("reply_parameters", fields)
        self.assertEqual(json.loads(fields["media"]), [{"type": "photo", "media": "attach://photo0"}, {"type": "photo", "media": "attach://photo1"}])
        self.assertEqual([name for name, _ in files], ["photo0", "photo1"])


def agent() -> SimpleNamespace:
    channels = mock.Mock()
    channels.slack_token.return_value = "xoxb-1"
    channels.lark_client.return_value = ("https://open.larksuite.com", "t-1")
    channels.telegram_token.return_value = "1:t"
    return SimpleNamespace(channels=channels, log=lambda _: None, config={"agentId": "a1"})


class PostInThreadTest(unittest.TestCase):
    """A source's post_in_thread: the text, then the images in the same place."""

    def setUp(self) -> None:
        files = Files(self)
        self.paths = [files.write("staging.png", PNG), files.write("prod.jpg", JPEG)]

    def test_slack(self) -> None:
        with mock.patch.object(slack, "post") as posted, mock.patch.object(slack, "upload_images") as uploaded:
            SlackSource(agent()).post_in_thread({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Released.", images=self.paths)
        posted.assert_called_once_with("xoxb-1", "C1", "1.0", "Released.")
        token, channel, thread, images = uploaded.call_args.args
        self.assertEqual((token, channel, thread, [image.name for image in images]), ("xoxb-1", "C1", "1.0", ["staging.png", "prod.jpg"]))
        #-- no images: the text only
        with mock.patch.object(slack, "post"), mock.patch.object(slack, "upload_images") as uploaded:
            SlackSource(agent()).post_in_thread({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Released.")
        uploaded.assert_not_called()

    def test_a_bad_image_sends_nothing(self) -> None:
        with mock.patch.object(slack, "post") as posted, self.assertRaises(ValueError):
            SlackSource(agent()).post_in_thread({"channel": "C1", "threadTs": "1.0", "connector": "c1"}, "Released.", images=self.paths * 3)
        posted.assert_not_called()

    def test_lark(self) -> None:
        with mock.patch.object(lark, "reply", return_value="om_2") as replied, mock.patch.object(lark, "upload_image", side_effect=["k1", "k2"]), \
                mock.patch.object(lark, "reply_image") as images:
            LarkSource(agent()).post_in_thread({"chatId": "oc_1", "rootId": "om_1", "connector": "c2"}, "Released.", images=self.paths)
        self.assertEqual(replied.call_args.args[2:], ("om_1", "Released."))
        self.assertEqual([call.args[2:] for call in images.call_args_list], [("om_1", "k1"), ("om_1", "k2")])

    def test_telegram(self) -> None:
        source = TelegramSource(agent())
        with mock.patch.object(telegram, "send", return_value="15"), mock.patch.object(telegram, "send_photos", return_value=["16", "17"]) as photos:
            source.post_in_thread({"chatId": "-1001", "rootId": "10", "topicId": "5", "connector": "app1"}, "Released.", images=self.paths)
        token, chat, images, reply_to, topic = photos.call_args.args
        self.assertEqual((token, chat, len(images), reply_to, topic), ("1:t", "-1001", 2, "10", "5"))
        #-- a reply to the photos reaches the agent: they are part of the chain
        self.assertIn(mock.call("app1", "-1001:16", "10"), source.agent.channels.queue.link.call_args_list)


if __name__ == "__main__":
    unittest.main()
