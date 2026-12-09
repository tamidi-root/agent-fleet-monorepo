"""The agent's Telegram bot, listened to by long polling (design/chat-socket-plan.md §11).

The Bot API has no socket: the listener holds `getUpdates` open (about 50 s) and Telegram answers the moment a message
comes. Telegram keeps what wasn't fetched for 24 hours, so a restart loses nothing and needs no catch-up: the offset of
the next update is kept in the chat queue, after the message is saved there. One reader per token: a second one gets 409.

Who may write to the bot (§11.2a) is checked here, before the queue: a message from a user or a group the tenant owner
didn't allow is not saved, not answered and never asked about; only the last few filtered out are kept, in memory, so
the tenant owner can ask the agent who tried. Allowed is not verified (identity.py still decides who they are). While
who may write isn't readable (access None), nothing is fetched: Telegram keeps the messages until it is.
"""

from __future__ import annotations

import collections
import threading
import time
from collections.abc import Callable

from . import telegram
from .chat_queue import ChatQueue

FAILED_AFTER = 3
BACKOFF_S = (2, 5, 15, 30, 60, 120, 300)
POLL_S = 50
#-- the filtered-out senders and groups kept for the tenant owner to look at
FILTERED_KEPT = 20
#-- no limits: an empty list allows anyone
OPEN = {"allowedUsers": [], "allowedChats": []}


def allowed(access: dict | None, user: str, chat: str, direct: bool) -> bool:
    """Whether a message may reach the agent: its sender allowed, and a direct chat or an allowed group. None (not
    readable yet): nobody."""
    if access is None:
        return False
    users, chats = [str(item) for item in access.get("allowedUsers") or []], [str(item) for item in access.get("allowedChats") or []]
    return (not users or user in users) and (direct or not chats or chat in chats)


def group_allowed(access: dict | None, chat: str) -> bool:
    if access is None:
        return False
    chats = [str(item) for item in access.get("allowedChats") or []]
    return not chats or chat in chats


def thread_key(place: dict) -> str:
    """The memory key of the conversation (sources.TelegramSource): a direct chat is one conversation, a forum topic is
    one, and in a group each reply chain is one, from its first message."""
    chat = place["chatId"]
    if place.get("topicId"):
        return f"tg:{chat}:t{place['topicId']}"
    if place.get("chatType") == "private":
        return f"tg:{chat}"
    return f"tg:{chat}:{place.get('rootId') or place['messageId']}"


def person_name(user: dict) -> str:
    return " ".join(filter(None, [str(user.get("first_name") or ""), str(user.get("last_name") or "")])).strip()


def message_text(message: dict) -> tuple[str, list[str]]:
    """Its text (or a file's caption) and the names of its files."""
    files: list[str] = []
    document = message.get("document") or {}
    if document:
        files.append(str(document.get("file_name") or "a file"))
    for kind in ("photo", "video", "voice", "audio", "video_note", "sticker", "animation"):
        if message.get(kind) and not document:
            found = message.get(kind)
            files.append(str(found.get("file_name") if isinstance(found, dict) and found.get("file_name") else f"a {kind.replace('_', ' ')}"))
    text = str(message.get("text") or message.get("caption") or "")
    if not text and not files:
        text = "[a message with no text]"
    return text.strip(), files


#-- a message's file, in this order (an animation comes with a document too); the name of one that has none
FILE_KINDS = ("document", "photo", "video", "voice", "audio", "video_note", "animation", "sticker")
UNNAMED = {"photo": "photo.jpg", "voice": "voice.ogg", "video_note": "video.mp4", "sticker": "sticker.webp"}


def file_refs(message: dict) -> list[dict]:
    """How to download the file of a message (a photo at its largest size)."""
    for kind in FILE_KINDS:
        found = message.get(kind)
        if kind == "photo" and isinstance(found, list):
            found = found[-1] if found else None
        if isinstance(found, dict) and found.get("file_id"):
            return [{"name": str(found.get("file_name") or UNNAMED.get(kind) or kind), "type": str(found.get("mime_type") or ""),
                     "size": int(found.get("file_size") or 0), "fileId": str(found["file_id"])}]
    return []


def mentioned(message: dict, me_id: str, me_name: str) -> bool:
    """An @mention of the bot, a mention by name, or a reply to one of its messages."""
    if str(((message.get("reply_to_message") or {}).get("from") or {}).get("id") or "") == me_id:
        return True
    text = str(message.get("text") or message.get("caption") or "")
    for entity in [*(message.get("entities") or []), *(message.get("caption_entities") or [])]:
        if entity.get("type") == "mention" and me_name:
            said = text[int(entity.get("offset") or 0): int(entity.get("offset") or 0) + int(entity.get("length") or 0)]
            if said.lstrip("@").lower() == me_name.lower():
                return True
        if entity.get("type") == "text_mention" and str((entity.get("user") or {}).get("id") or "") == me_id:
            return True
        if entity.get("type") == "bot_command" and me_name and f"@{me_name.lower()}" in text.lower():
            return True
    return False


def telegram_item(message: dict, ref: str, me_id: str, me_name: str, queue: ChatQueue | None) -> dict | None:
    """A message as the agent's chat item, or None when the delivery rule leaves it: a direct message, a mention of the
    bot or a reply to it, or a reply in a chain the bot is in. Bots (other agents included) and channel posts are left."""
    sender, chat = message.get("from") or {}, message.get("chat") or {}
    user, chat_id, message_id = str(sender.get("id") or ""), str(chat.get("id") or ""), str(message.get("message_id") or "")
    if not user or sender.get("is_bot") or user == me_id or not chat_id or not message_id or chat.get("type") not in ("private", "group", "supergroup"):
        return None
    direct = chat.get("type") == "private"
    parent = str((message.get("reply_to_message") or {}).get("message_id") or "")
    topic = str(message.get("message_thread_id") or "") if message.get("is_topic_message") else ""
    root = (queue.root_of(ref, f"{chat_id}:{parent}") if queue is not None and parent else "") or parent
    me = mentioned(message, me_id, me_name)
    in_chain = bool(parent) and queue is not None and queue.in_thread(ref, f"{chat_id}:{root}")
    if not (direct or me or in_chain):
        return None
    text, files = message_text(message)
    return {
        "provider": "telegram", "connector": ref, "at": int(message.get("date") or time.time()) * 1000, "account": me_id,
        "mentions": [me_id] if me else [], "text": text, "files": files, "fileRefs": file_refs(message),
        "place": {"chatId": chat_id, "chatType": "private" if direct else "group", "messageId": message_id,
                  **({"replyTo": parent} if parent else {}), **({"rootId": root} if root and not direct else {}), **({"topicId": topic} if topic else {}),
                  "user": user, "userName": person_name(sender), **({"userHandle": f"@{sender['username']}"} if sender.get("username") else {}),
                  **({"chatTitle": str(chat.get("title") or "")} if not direct else {})},
    }


def keep(queue: ChatQueue, item: dict) -> bool:
    """A delivered message saved (False: seen before); its chain is remembered, so a reply to it finds the chain's start."""
    place = item["place"]
    if place["chatType"] != "private":
        root = place.get("rootId") or place["messageId"]
        queue.link(item["connector"], f"{place['chatId']}:{place['messageId']}", root)
    return queue.save(item["connector"], "telegram", f"{place['chatId']}:{place['messageId']}", item, thread_key(place), place["user"], item["at"])


class TelegramListener:
    """One bot's long polling, on a thread of its own, until stopped."""

    def __init__(self, ref: str, token: str, queue: ChatQueue, report: Callable[..., None], arrived: threading.Event, log: Callable[[str], None],
                 access: dict | None = None) -> None:
        self.ref, self.token, self.queue, self.report, self.arrived, self.log = ref, token, queue, report, arrived, log
        self.access = access
        self.me_id, self.me_name = "", ""
        self.filtered: collections.OrderedDict[tuple[str, str], dict] = collections.OrderedDict()
        self.left: set[str] = set()
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, name=f"telegram-{ref[:8]}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()

    def set_access(self, access: dict | None) -> None:
        """Who may write, changed in place (the connection stays); None: nobody until it is readable."""
        self.access = access
        self.left.clear()

    def run(self) -> None:
        failures = 0
        connected = False
        while not self.stopped.is_set():
            if self.access is None:
                #-- fail closed: nothing fetched (Telegram keeps it) until who may write is readable
                self.stopped.wait(5)
                continue
            try:
                if not self.me_id:
                    telegram.delete_webhook(self.token)
                    bot = telegram.me(self.token)
                    self.me_id, self.me_name = str(bot.get("id") or ""), str(bot.get("username") or "")
                    if not bot.get("can_read_all_group_messages"):
                        #-- privacy mode on: Telegram gives the bot replies and commands in groups, never a plain @mention
                        self.log(f"telegram app {self.ref[:8]}: privacy mode is on, so @mentions in groups never reach the bot: turn it off in "
                                 "BotFather (/setprivacy) and add the bot to its groups again")
                    self.report("CONNECTED", None, f"@{self.me_name}" if self.me_name else "", "")
                    connected = True
                self.poll_once()
                #-- a failed poll reported FAILED: the first one that works again says so
                if not connected:
                    self.report("CONNECTED", None, f"@{self.me_name}" if self.me_name else "", "")
                    connected = True
                failures = 0
            except telegram.TelegramError as error:
                failures += 1
                if error.code == 409:
                    connected = False
                    self.report("FAILED", "token used elsewhere")
                elif error.code in (401, 404):
                    connected = False
                    self.me_id = ""
                    self.report("FAILED", "token revoked")
                    self.stopped.wait(1800)
                    continue
                elif failures >= FAILED_AFTER:
                    #-- a network blip on a long poll is common: failed only once it keeps failing
                    connected = False
                    self.report("FAILED", "connection_failed")
                self.log(f"telegram app {self.ref[:8]}: {str(error)[:200]}")
                self.stopped.wait(BACKOFF_S[min(failures, len(BACKOFF_S) - 1)])

    def poll_once(self, timeout: int = POLL_S) -> int:
        """One long poll: each update handled, then the offset moved past it. How many messages were saved."""
        saved = 0
        for update in telegram.updates(self.token, self.queue.cursor(self.ref), timeout):
            saved += self.handle(update)
            self.queue.set_cursor(self.ref, int(update.get("update_id") or 0) + 1)
        if saved:
            self.arrived.set()
        return saved

    def handle(self, update: dict) -> int:
        access = self.access
        joined = update.get("my_chat_member")
        if isinstance(joined, dict):
            chat = joined.get("chat") or {}
            status = str((joined.get("new_chat_member") or {}).get("status") or "")
            if chat.get("type") in ("group", "supergroup", "channel") and status in ("member", "administrator") and not group_allowed(access, str(chat.get("id") or "")):
                self.refuse_group(chat, joined.get("from") or {})
            return 0
        message = update.get("message")
        if not isinstance(message, dict):
            return 0
        sender, chat = message.get("from") or {}, message.get("chat") or {}
        user, chat_id, direct = str(sender.get("id") or ""), str(chat.get("id") or ""), chat.get("type") == "private"
        if sender.get("is_bot"):
            if not direct and mentioned(message, self.me_id, self.me_name):
                #-- an anonymous admin writes as a bot (GroupAnonymousBot): left, as another agent's bot is
                self.log(f"telegram app {self.ref[:8]}: a mention from a bot account was left (an anonymous admin, or another bot)")
            return 0
        if not direct and chat.get("type") in ("group", "supergroup") and not group_allowed(access, chat_id):
            self.refuse_group(chat, sender)
            return 0
        item = telegram_item(message, self.ref, self.me_id, self.me_name, self.queue)
        if not item:
            return 0
        if not allowed(access, user, chat_id, direct):
            #-- only what would have reached the agent is noted (not a group's chatter)
            self.note_filtered("user", user, person_name(sender), str(sender.get("username") or ""), "" if direct else str(chat.get("title") or ""))
            return 0
        return int(keep(self.queue, item))

    def refuse_group(self, chat: dict, by: dict) -> None:
        """A group the tenant owner didn't allow: noted, and the bot leaves it (once)."""
        chat_id = str(chat.get("id") or "")
        self.note_filtered("group", chat_id, str(chat.get("title") or ""), "", "", by=f"{person_name(by)} {('@' + by['username']) if by.get('username') else ''}".strip())
        if chat_id in self.left:
            return
        self.left.add(chat_id)
        try:
            telegram.leave(self.token, chat_id)
            self.log(f"telegram app {self.ref[:8]}: left a group that isn't allowed")
        except telegram.TelegramError as error:
            self.log(f"telegram app {self.ref[:8]}: couldn't leave a group that isn't allowed ({error})")

    def note_filtered(self, kind: str, ident: str, name: str, handle: str, where: str, by: str = "") -> None:
        key = (kind, ident)
        self.filtered.pop(key, None)
        self.filtered[key] = {"kind": kind, "id": ident, "name": name, **({"handle": f"@{handle}"} if handle else {}), **({"where": where} if where else {}),
                              **({"addedBy": by} if by else {}), "at": int(time.time())}
        while len(self.filtered) > FILTERED_KEPT:
            self.filtered.popitem(last=False)
        self.log(f"telegram app {self.ref[:8]}: a message from a {kind} that isn't allowed was dropped")

    def filtered_out(self) -> list[dict]:
        """The last ones filtered out, newest first."""
        return list(reversed(self.filtered.values()))
