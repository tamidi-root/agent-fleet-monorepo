"""The agent's Google Chat app, listened to through Pub/Sub (design/chat-socket-plan.md §13).

Chat publishes each event of the app to a Pub/Sub topic; the listener holds a streaming pull on the subscription, an
outbound gRPC stream, so a message arrives at once and the computer needs no public address. An event is acked after it
is saved in the chat queue, so a restart loses nothing: Pub/Sub keeps what wasn't acked (7 days by the setup script).
A redelivery is dropped by the message's name.

Chat itself decides what reaches the app: direct messages, and @mentions of it in spaces. Messages from other apps
(other agents included) never come. Visibility in the Chat API configuration keeps the app inside the organization, so
there is no allowed list as on Telegram.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from datetime import datetime

from . import gchat
from .chat_queue import ChatQueue

FAILED_AFTER = 3
BACKOFF_S = (2, 5, 15, 30, 60, 120, 300)
#-- the stream counts as connected once it has run this long without an error
SETTLED_S = 5
#-- at most this many events in hand at once
MAX_OUTSTANDING = 10
#-- the account a message mentions when it mentions the app (Chat already sends only what is for the app)
ME = "app"


def short(name: str) -> str:
    """The last part of a resource name (spaces/AAA/threads/BBB → BBB)."""
    return str(name or "").rstrip("/").rsplit("/", 1)[-1]


def thread_key(place: dict) -> str:
    """The memory key of the conversation (sources.GoogleChatSource): a direct message with the app is one conversation;
    in a space each thread is one."""
    space = short(place["space"])
    if place.get("spaceType") == "DIRECT_MESSAGE" or not place.get("thread"):
        return f"gc:{space}"
    return f"gc:{space}:{short(place['thread'])}"


def event_of(data: bytes) -> dict:
    """A Pub/Sub message's Chat event, in the classic shape (`type`, `space`, `message`, `user`). An event for a
    Workspace add-on (`chat.messagePayload`) is turned into it."""
    found = json.loads(data or b"{}")
    if not isinstance(found, dict):
        return {}
    chat = found.get("chat")
    if isinstance(chat, dict) and isinstance(chat.get("messagePayload"), dict):
        payload = chat["messagePayload"]
        return {"type": "MESSAGE", "space": payload.get("space") or {}, "message": payload.get("message") or {}, "user": chat.get("user") or {}}
    return found


def millis(value: str) -> int:
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return int(time.time() * 1000)


def file_refs(message: dict) -> list[dict]:
    """How to download the files of a message (uploaded to Chat; a Drive file is only named)."""
    out = []
    for item in message.get("attachment") or []:
        resource = str((item.get("attachmentDataRef") or {}).get("resourceName") or "")
        if resource:
            out.append({"name": str(item.get("contentName") or "a file"), "type": str(item.get("contentType") or ""), "size": 0, "resource": resource})
    return out


def bot_of(message: dict) -> tuple[str, str]:
    """The app's own user (users/…) and name, from a mention of it in the message."""
    for note in message.get("annotations") or []:
        user = ((note.get("userMention") or {}).get("user") or {}) if note.get("type") == "USER_MENTION" else {}
        if user.get("type") == "BOT":
            return str(user.get("name") or ""), str(user.get("displayName") or "")
    return "", ""


def gchat_item(event: dict, ref: str) -> dict | None:
    """A Chat event as the agent's chat item, or None when it isn't a person's message (the app added or removed, a
    card click, another app)."""
    if event.get("type") not in ("MESSAGE", "ADDED_TO_SPACE"):
        return None
    message = event.get("message") or {}
    sender = message.get("sender") or event.get("user") or {}
    space = message.get("space") or event.get("space") or {}
    name, space_name, user = str(message.get("name") or ""), str(space.get("name") or ""), str(sender.get("name") or "")
    if not name or not space_name or not user or sender.get("type") == "BOT":
        return None
    kind = str(space.get("spaceType") or space.get("type") or "")
    direct = kind in ("DIRECT_MESSAGE", "DM") or bool(space.get("singleUserBotDm"))
    thread = str((message.get("thread") or {}).get("name") or "")
    files = file_refs(message)
    #-- a Drive file is only named: the app can't open it
    names = [ref_["name"] for ref_ in files] + [str(item.get("contentName") or "a Drive file") for item in message.get("attachment") or [] if item.get("driveDataRef")]
    #-- argumentText: the text without the mention of the app
    text = str(message.get("argumentText") or message.get("text") or "").strip()
    if not text and not names:
        text = "[a message with no text]"
    email = str(sender.get("email") or "")
    return {
        "provider": "gchat", "connector": ref, "at": millis(str(message.get("createTime") or event.get("eventTime") or "")), "account": ME,
        "mentions": [ME], "text": text, "files": names, "fileRefs": files,
        "place": {"space": space_name, "spaceType": "DIRECT_MESSAGE" if direct else "SPACE", "messageId": name,
                  **({"thread": thread} if thread else {}), **({"threadReply": True} if message.get("threadReply") else {}),
                  "user": user, "userName": str(sender.get("displayName") or ""), **({"userEmail": email} if email else {}),
                  **({"spaceTitle": str(space.get("displayName") or "")} if not direct and space.get("displayName") else {})},
    }


def keep(queue: ChatQueue, item: dict) -> bool:
    """A delivered message saved (False: seen before, a redelivery)."""
    place = item["place"]
    return queue.save(item["connector"], "gchat", place["messageId"], item, thread_key(place), place["user"], item["at"])


class GoogleChatListener:
    """One app's streaming pull, on a thread of its own, until stopped."""

    def __init__(self, ref: str, secret: dict, queue: ChatQueue, report: Callable[..., None], arrived: threading.Event, log: Callable[[str], None],
                 subscribe: Callable[..., object] | None = None) -> None:
        self.ref, self.secret, self.queue, self.report, self.arrived, self.log = ref, secret, queue, report, arrived, log
        self.subscription = str(secret.get("subscription") or "")
        self.project = self.subscription.split("/")[1] if self.subscription.count("/") >= 3 else ""
        self.handle = ""
        #-- tests give their own: (callback) → a future with result(timeout) and cancel()
        self.subscribe = subscribe
        self.future = None
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, name=f"gchat-{ref[:8]}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()
        future = self.future
        if future is not None:
            future.cancel()

    def open(self, callback: Callable[[object], None]):
        """The streaming pull (google-cloud-pubsub), on the service account's credentials."""
        if self.subscribe is not None:
            return self.subscribe(callback)
        from google.cloud import pubsub_v1

        client = pubsub_v1.SubscriberClient(credentials=gchat.credentials(self.secret, gchat.PUBSUB_SCOPE))
        return client.subscribe(self.subscription, callback=callback, flow_control=pubsub_v1.types.FlowControl(max_messages=MAX_OUTSTANDING))

    def run(self) -> None:
        failures = 0
        while not self.stopped.is_set():
            try:
                self.future = self.open(self.received)
                try:
                    self.future.result(timeout=SETTLED_S)
                except TimeoutError:
                    #-- still running: the stream is up
                    self.report("CONNECTED", None, self.handle, self.project)
                    failures = 0
                    self.future.result()
                if self.stopped.is_set():
                    return
                failures += 1
            except Exception as error:  # noqa: BLE001 - google's errors come as many kinds; told apart by name
                if self.stopped.is_set():
                    return
                failures += 1
                failed = failure(error)
                if failed:
                    self.report("FAILED", failed)
                    self.log(f"gchat app {self.ref[:8]}: {failed} ({type(error).__name__})")
                    self.stopped.wait(1800 if failed in ("key revoked", "subscription not found") else 300)
                    continue
                if failures >= FAILED_AFTER:
                    self.report("FAILED", "connection_failed")
                self.log(f"gchat app {self.ref[:8]}: {type(error).__name__}: {str(error)[:200]}")
            self.stopped.wait(BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])

    def received(self, message) -> None:
        """One Pub/Sub message: saved, then acked; one that can't be saved is nacked (Pub/Sub gives it again)."""
        try:
            self.handle_event(event_of(message.data))
        except ValueError as error:
            #-- not an event (not JSON): nothing to keep
            self.log(f"gchat app {self.ref[:8]}: an event that can't be read was dropped ({error})")
        except Exception as error:  # noqa: BLE001 - kept by Pub/Sub, given again
            self.log(f"gchat app {self.ref[:8]}: an event wasn't saved ({type(error).__name__}: {error})")
            message.nack()
            return
        message.ack()

    def handle_event(self, event: dict) -> int:
        kind = str(event.get("type") or "")
        if kind == "REMOVED_FROM_SPACE":
            self.log(f"gchat app {self.ref[:8]}: removed from a space")
        elif kind == "ADDED_TO_SPACE" and not event.get("message"):
            self.log(f"gchat app {self.ref[:8]}: added to a space")
        _, name = bot_of(event.get("message") or {})
        if name and name != self.handle:
            #-- the app's name as people see it: shown on its card
            self.handle = name
            self.report("CONNECTED", None, name, self.project)
        item = gchat_item(event, self.ref)
        if not item:
            return 0
        saved = int(keep(self.queue, item))
        if saved:
            self.arrived.set()
        return saved


def failure(error: Exception) -> str:
    """What a failed stream means for the tenant owner, or "" when it is worth trying again soon."""
    kind = type(error).__name__
    if kind == "PermissionDenied":
        return "no access to the subscription"
    if kind == "NotFound":
        return "subscription not found"
    if kind in ("RefreshError", "Unauthenticated") or isinstance(error, gchat.GoogleChatError):
        return "key revoked"
    return ""
