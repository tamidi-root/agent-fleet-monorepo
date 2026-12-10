"""The agent's Lark app, listened to over its long connection (design/chat-socket-plan.md §4, §10.4).

Lark's long connection is lark-oapi's websocket client. It keeps one event loop for the whole module, so each app runs
in a process of its own: the child connects with the app id and secret, saves each `im.message.receive_v1` event that
passes the delivery rule in the agent's chat queue (on the volume, SQLite in WAL mode) and returns, which acknowledges
it, well within Lark's 3 seconds. The parent thread checks the credentials first (the tenant token, the bot's name and
open_id), reports the connection, restarts the child when it dies (backing off) and catches up on reconnect: the chats
the bot was active in, since the last message saved. On Lark's free plan a catch-up costs API calls, so only then.
"""

from __future__ import annotations

import json
import multiprocessing
import re
import threading
import time
from collections.abc import Callable

from . import lark
from .chat_queue import ChatQueue

BACKOFF_S = (2, 5, 15, 30, 60, 120, 300)
#-- the child is taken as connected once it has run this long
SETTLED_S = 5
CATCH_UP_S = 86400
MENTION_KEY = re.compile(r"@_user_\d+")


def message_text(message_type: str, content: str, mentions: list[dict]) -> tuple[str, list[str]]:
    """A message's text and the names of its files; mentions written as @Name."""
    try:
        body = json.loads(content or "{}")
    except ValueError:
        body = {}
    files: list[str] = []
    if message_type == "text":
        text = str(body.get("text") or "")
    elif message_type == "post":
        post = body if "content" in body else next((value for value in body.values() if isinstance(value, dict)), {})
        lines = [str(post.get("title") or "")]
        for paragraph in post.get("content") or []:
            lines.append("".join(str(part.get("text") or (f"@{part.get('user_name')}" if part.get("tag") == "at" else "")) for part in paragraph if isinstance(part, dict)))
        text = "\n".join(line for line in lines if line)
    elif message_type in ("file", "image", "media", "audio"):
        files.append(str(body.get("file_name") or message_type))
        text = ""
    else:
        text = f"[a {message_type} message]"
    names = {str(item.get("key")): str(item.get("name") or "") for item in mentions}
    return MENTION_KEY.sub(lambda match: f"@{names.get(match.group(0)) or 'someone'}", text).strip(), files


def file_refs(message_type: str, content: str, message_id: str) -> list[dict]:
    """How to download the files of a message (its resources: an image, a file, audio, a video, the images of a post)."""
    try:
        body = json.loads(content or "{}")
    except ValueError:
        return []
    if not isinstance(body, dict):
        return []
    found: list[tuple[str, str, str]] = []
    if message_type == "image" and body.get("image_key"):
        found.append(("image", str(body["image_key"]), "image"))
    elif message_type in ("file", "audio", "media") and body.get("file_key"):
        found.append(("file", str(body["file_key"]), str(body.get("file_name") or message_type)))
    elif message_type == "post":
        post = body if "content" in body else next((value for value in body.values() if isinstance(value, dict)), {})
        for paragraph in post.get("content") or []:
            for part in paragraph if isinstance(paragraph, list) else []:
                if isinstance(part, dict) and part.get("tag") == "img" and part.get("image_key"):
                    found.append(("image", str(part["image_key"]), "image"))
                elif isinstance(part, dict) and part.get("tag") == "media" and part.get("file_key"):
                    found.append(("file", str(part["file_key"]), str(part.get("file_name") or "video")))
    return [{"name": name, "type": "", "messageId": message_id, "key": key, "kind": kind} for kind, key, name in found]


def lark_item(event: dict, ref: str, me: str, queue: ChatQueue | None) -> dict | None:
    """An `im.message.receive_v1` event as the agent's chat item, or None when the delivery rule leaves it: a direct
    message to the bot, a mention of it, or a reply in a thread it is in. Apps and bots (other agents included) and the
    agent's own messages are left."""
    sender, message = event.get("sender") or {}, event.get("message") or {}
    user = str(((sender.get("sender_id") or {}).get("open_id")) or "")
    if sender.get("sender_type") != "user" or not user or user == me:
        return None
    chat, message_id = str(message.get("chat_id") or ""), str(message.get("message_id") or "")
    if not chat or not message_id:
        return None
    direct = message.get("chat_type") == "p2p"
    root = str(message.get("root_id") or "")
    mentions = [item for item in message.get("mentions") or [] if isinstance(item, dict)]
    mentioned_ids = [str((item.get("id") or {}).get("open_id") or "") for item in mentions]
    mentioned = bool(me) and me in mentioned_ids
    in_thread = bool(root) and root != message_id and queue is not None and queue.in_thread(ref, f"{chat}:{root}")
    if not (direct or mentioned or in_thread):
        return None
    text, files = message_text(str(message.get("message_type") or "text"), str(message.get("content") or ""), mentions)
    return {
        "provider": "lark", "connector": ref, "at": int(message.get("create_time") or time.time() * 1000), "account": me,
        "mentions": [open_id for open_id in mentioned_ids if open_id], "text": text, "files": files,
        "fileRefs": file_refs(str(message.get("message_type") or "text"), str(message.get("content") or ""), message_id),
        "place": {"chatId": chat, "chatType": "p2p" if direct else "group", "messageId": message_id, **({"rootId": root} if root else {}), "user": user},
    }


def keep(queue: ChatQueue, item: dict) -> bool:
    """A delivered message saved (False: seen before); the chat or thread is remembered for replies and the catch-up."""
    place = item["place"]
    root = place.get("rootId") or place["messageId"]
    queue.join(item["connector"], f"p2p:{place['chatId']}" if place["chatType"] == "p2p" else f"{place['chatId']}:{root}")
    thread = f"lark:{place['chatId']}" if place["chatType"] == "p2p" and not place.get("rootId") else f"lark:{place['chatId']}:{root}"
    return queue.save(item["connector"], "lark", place["messageId"], item, thread, place["user"], item["at"])


def listed_event(message: dict, direct: bool) -> dict:
    """A message as the list API gives it, in the event's shape (the catch-up)."""
    sender = message.get("sender") or {}
    return {
        "sender": {"sender_type": sender.get("sender_type"), "sender_id": {"open_id": sender.get("id")}},
        "message": {"message_id": message.get("message_id"), "root_id": message.get("root_id"), "chat_id": message.get("chat_id"),
                    "chat_type": "p2p" if direct else "group", "message_type": message.get("msg_type"),
                    "content": (message.get("body") or {}).get("content"), "mentions": [{"key": item.get("key"), "name": item.get("name"), "id": {"open_id": item.get("id")}}
                                                                          for item in message.get("mentions") or []],
                    "create_time": message.get("create_time")},
    }


def run_child(domain: str, app_id: str, app_secret: str, queue_path: str, ref: str, me: str, signal) -> None:  # pragma: no cover - needs Lark
    """The child process: lark-oapi's long connection, until the parent stops it. Each saved message is signalled."""
    import lark_oapi
    from lark_oapi.api.im.v1 import P2ImMessageReceiveV1

    queue = ChatQueue(queue_path)

    def received(data: P2ImMessageReceiveV1) -> None:
        event = json.loads(lark_oapi.JSON.marshal(data.event) or "{}")
        item = lark_item(event, ref, me, queue)
        if item and keep(queue, item):
            signal.send("message")

    handler = lark_oapi.EventDispatcherHandler.builder("", "").register_p2_im_message_receive_v1(received).build()
    client = lark_oapi.ws.Client(app_id, app_secret, event_handler=handler, domain=domain, log_level=lark_oapi.LogLevel.WARNING)
    client.start()


class LarkListener:
    """One app's long connection: a child process watched by a thread, until stopped."""

    def __init__(self, ref: str, secret: dict, queue: ChatQueue, report: Callable[..., None], arrived: threading.Event, log: Callable[[str], None]) -> None:
        self.ref, self.queue, self.report, self.arrived, self.log = ref, queue, report, arrived, log
        self.domain = str(secret.get("domain") or "").rstrip("/")
        self.app_id, self.app_secret = str(secret.get("appId") or ""), str(secret.get("appSecret") or "")
        self.me = ""
        self.settled = False
        self.token: tuple[str, float] = ("", 0.0)
        self.child: multiprocessing.process.BaseProcess | None = None
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, name=f"lark-{ref[:8]}", daemon=True)

    def tenant_token(self) -> str:
        token, until = self.token
        if not token or until - time.time() < lark.TOKEN_MARGIN_S:
            self.token = lark.tenant_token(self.domain, self.app_id, self.app_secret)
        return self.token[0]

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()
        child = self.child
        if child and child.is_alive():
            child.terminate()

    def run(self) -> None:
        failures = 0
        while not self.stopped.is_set():
            try:
                token = self.tenant_token()
                bot = lark.bot_info(self.domain, token)
                self.me = str(bot.get("open_id") or "")
                self.listen(str(bot.get("app_name") or ""), lark.organization(self.domain, token))
            except lark.LarkError as error:
                failures += 1
                if error.transient:
                    #-- Lark not reached (network, rate limited, its own outage): not the credentials; tried again soon
                    self.log(f"lark app {self.ref[:8]}: Lark not reached ({str(error)[:200]})")
                    self.report("FAILED", "connection_failed")
                    self.stopped.wait(BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])
                    continue
                self.log(f"lark app {self.ref[:8]}: credentials refused ({str(error)[:200]})")
                self.report("FAILED", "invalid_credentials")
                self.stopped.wait(1800 if failures > 3 else BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])
                continue
            except Exception as error:  # noqa: BLE001 - tried again, backing off
                #-- a connection that held for a while starts the back-off over
                failures = 1 if self.settled else failures + 1
                self.log(f"lark app {self.ref[:8]}: {str(error)[:200]}")
                self.report("FAILED", "connection_failed")
            self.stopped.wait(BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])

    def listen(self, handle: str, workspace: str) -> None:
        context = multiprocessing.get_context("spawn")
        parent, child_end = context.Pipe(duplex=False)
        self.child = context.Process(target=run_child, args=(self.domain, self.app_id, self.app_secret, self.queue.path, self.ref, self.me, child_end),
                                     name=f"lark-{self.ref[:8]}", daemon=True)
        self.child.start()
        child_end.close()
        started, reported = time.time(), False
        self.settled = False
        while not self.stopped.is_set() and self.child.is_alive():
            if parent.poll(1):
                try:
                    parent.recv()
                    self.arrived.set()
                except EOFError:
                    break
            if not reported and time.time() - started >= SETTLED_S:
                reported = self.settled = True
                self.report("CONNECTED", None, handle, workspace)
                threading.Thread(target=self.catch_up, name=f"lark-catch-up-{self.ref[:8]}", daemon=True).start()
        if not self.stopped.is_set():
            raise RuntimeError(f"the long connection ended (exit {self.child.exitcode})")

    def catch_up(self) -> None:
        last = self.queue.last_at(self.ref)
        if not last:
            return
        since = max(last, int((time.time() - CATCH_UP_S) * 1000))
        found = 0
        try:
            chats = dict.fromkeys(thread.split(":", 1)[1] if thread.startswith("p2p:") else thread.split(":", 1)[0] for thread in self.queue.threads(self.ref, since))
            for chat in list(chats)[:20]:
                direct = self.queue.in_thread(self.ref, f"p2p:{chat}")
                for message in lark.messages_since(self.domain, self.tenant_token(), chat, since // 1000):
                    item = lark_item(listed_event(message, direct), self.ref, self.me, self.queue)
                    found += bool(item and keep(self.queue, item))
        except lark.LarkError as error:
            self.log(f"lark app {self.ref[:8]}: catch-up stopped ({error})")
        if found:
            self.log(f"lark app {self.ref[:8]}: {found} message(s) caught up")
            self.arrived.set()
