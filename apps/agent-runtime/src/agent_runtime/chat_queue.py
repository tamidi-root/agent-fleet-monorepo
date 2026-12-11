"""The agent's own chat queue (design/chat-socket-plan.md §4, §10.4): what its Slack, Lark, Telegram and Google Chat apps receive, kept on its
volume until handled.

A listener saves an event here and only then acknowledges it to Slack, Lark or Pub/Sub (Google Chat) (or moves past it on Telegram), so nothing acknowledged is lost when the
runtime stops. A message seen again (Slack retries an envelope it got no answer to, Lark redelivers an event not handled
in 3 s, the catch-up reads what was already pushed) is dropped by its id: handled ones stay as tombstones for a while.
Messages one person sends in one place within a moment of each other are handed out as one. SQLite in WAL mode, so a
listener in another process (lark_bot.py) writes into it too.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time

#-- messages from one person in one place this close together are one item; a message this fresh waits for the rest
BURST_S = 1.0
#-- a failed item comes back after this many seconds times its tries; given up after MAX_TRIES
RETRY_S = 30
MAX_TRIES = 3
#-- handled ids kept to drop a redelivery, this long
TOMBSTONE_S = 7 * 86400


def now_ms() -> int:
    return int(time.time() * 1000)


class ChatQueue:
    def __init__(self, path: str) -> None:
        self.path = path
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=10)
        self.db.execute("pragma journal_mode = wal")
        self.db.executescript(
            """
            create table if not exists items (id text primary key, channel text not null, provider text not null, place text not null,
                sender text not null, item text not null, at integer not null, seen_at integer not null, delivered_at integer,
                tries integer not null default 0, state text not null default 'new', next_at integer not null default 0,
                merged_into text not null default '');
            create index if not exists items_state on items(state, next_at);
            create table if not exists threads (channel text not null, thread text not null, at integer not null, primary key (channel, thread));
            create table if not exists marks (channel text primary key, at integer not null);
            create table if not exists roots (channel text not null, message text not null, root text not null, at integer not null, primary key (channel, message));
            create table if not exists cursors (channel text primary key, value integer not null);
            create table if not exists answers (channel text not null, message text not null, thread text not null, at integer not null, primary key (channel, message));
            """
        )
        self.db.commit()

    def save(self, channel: str, provider: str, message_id: str, item: dict, place: str, sender: str, at: int) -> bool:
        """A received message, kept until handled; False when it was seen before (a redelivery: acknowledge it again only)."""
        key = f"{channel}:{message_id}"
        with self.lock:
            cursor = self.db.execute(
                "insert or ignore into items (id, channel, provider, place, sender, item, at, seen_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
                (key, channel, provider, place, sender, json.dumps({**item, "id": key}, ensure_ascii=False), int(at or now_ms()), now_ms()),
            )
            self.db.execute("insert into marks (channel, at) values (?, ?) on conflict(channel) do update set at = max(at, excluded.at)", (channel, int(at or now_ms())))
            self.db.commit()
            return cursor.rowcount == 1

    def seen(self, channel: str, message_id: str) -> bool:
        with self.lock:
            return self.db.execute("select 1 from items where id = ?", (f"{channel}:{message_id}",)).fetchone() is not None

    def last_at(self, channel: str) -> int:
        """The newest message saved for a channel (ms): where a catch-up starts."""
        with self.lock:
            row = self.db.execute("select at from marks where channel = ?", (channel,)).fetchone()
            return int(row[0]) if row else 0

    # -- threads the bot is in: a reply there reaches it without a mention ---------------------------------------------

    def join(self, channel: str, thread: str) -> None:
        with self.lock:
            self.db.execute("insert into threads (channel, thread, at) values (?, ?, ?) on conflict(channel, thread) do update set at = excluded.at", (channel, thread, now_ms()))
            self.db.commit()

    def in_thread(self, channel: str, thread: str) -> bool:
        with self.lock:
            return self.db.execute("select 1 from threads where channel = ? and thread = ?", (channel, thread)).fetchone() is not None

    def threads(self, channel: str, since_ms: int) -> list[str]:
        with self.lock:
            return [row[0] for row in self.db.execute("select thread from threads where channel = ? and at >= ? order by at desc limit 50", (channel, since_ms))]

    # -- the bot's own messages sent outside a thread: a thread started on one goes on with the conversation it answered ---

    def answered(self, channel: str, message: str, thread: str) -> None:
        """The bot's message (`chat:id`, as threads are named) answered in the conversation whose memory key is `thread`; a
        reply on it reaches the bot without a mention."""
        with self.lock:
            self.db.execute("insert into answers (channel, message, thread, at) values (?, ?, ?, ?) on conflict(channel, message) do update set thread = excluded.thread, at = excluded.at",
                            (channel, message, thread, now_ms()))
            self.db.execute("insert into threads (channel, thread, at) values (?, ?, ?) on conflict(channel, thread) do update set at = excluded.at", (channel, message, now_ms()))
            self.db.commit()

    def conversation_of(self, channel: str, message: str) -> str:
        """The memory key of the conversation the bot's message answered in, or "" (not one of its answers)."""
        with self.lock:
            row = self.db.execute("select thread from answers where channel = ? and message = ?", (channel, message)).fetchone()
            return str(row[0]) if row else ""

    # -- reply chains (Telegram names a reply's parent, never its root) and where a poll goes on from ----------------------

    def link(self, channel: str, message: str, root: str) -> None:
        """A message (its own or one it received) belongs to the chain that starts at `root`."""
        with self.lock:
            self.db.execute("insert into roots (channel, message, root, at) values (?, ?, ?, ?) on conflict(channel, message) do update set root = excluded.root, at = excluded.at",
                            (channel, message, root, now_ms()))
            self.db.execute("insert into threads (channel, thread, at) values (?, ?, ?) on conflict(channel, thread) do update set at = excluded.at",
                            (channel, f"{message.split(':', 1)[0]}:{root}", now_ms()))
            self.db.commit()

    def root_of(self, channel: str, message: str) -> str:
        with self.lock:
            row = self.db.execute("select root from roots where channel = ? and message = ?", (channel, message)).fetchone()
            return str(row[0]) if row else ""

    def cursor(self, channel: str) -> int:
        with self.lock:
            row = self.db.execute("select value from cursors where channel = ?", (channel,)).fetchone()
            return int(row[0]) if row else 0

    def set_cursor(self, channel: str, value: int) -> None:
        with self.lock:
            self.db.execute("insert into cursors (channel, value) values (?, ?) on conflict(channel) do update set value = max(value, excluded.value)", (channel, value))
            self.db.commit()

    # -- handing out ------------------------------------------------------------------------------------------------

    def take(self, under_way: set[str] | None = None) -> list[dict]:
        """The items ready now, oldest first: a burst from one person in one place as one item (its texts and files joined,
        the first message's id); a message younger than BURST_S, or with one that young right after it, waits."""
        now = now_ms()
        with self.lock:
            rows = self.db.execute(
                "select id, channel, place, sender, item, seen_at from items where state = 'new' and merged_into = '' and next_at <= ? order by at, seen_at", (now,),
            ).fetchall()
            groups: list[list[tuple]] = []
            last: dict[tuple[str, str, str], list[tuple]] = {}
            for row in rows:
                key = (row[1], row[2], row[3])
                group = last.get(key)
                if group and row[5] - group[-1][5] <= BURST_S * 1000:
                    group.append(row)
                else:
                    group = [row]
                    groups.append(group)
                    last[key] = group
            out = []
            for group in groups:
                if now - group[-1][5] < BURST_S * 1000 or (under_way and group[0][0] in under_way):
                    continue
                first = json.loads(group[0][4])
                if len(group) > 1:
                    rest = [json.loads(row[4]) for row in group[1:]]
                    first["text"] = "\n".join(filter(None, [str(first.get("text") or ""), *(str(item.get("text") or "") for item in rest)]))
                    first["files"] = [*(first.get("files") or []), *(name for item in rest for name in item.get("files") or [])]
                    first["fileRefs"] = [*(first.get("fileRefs") or []), *(ref for item in rest for ref in item.get("fileRefs") or [])]
                    first["mentions"] = list(dict.fromkeys([*(first.get("mentions") or []), *(m for item in rest for m in item.get("mentions") or [])]))
                    first["merged"] = [row[0] for row in group[1:]]
                    self.db.executemany("update items set merged_into = ? where id = ?", [(group[0][0], row[0]) for row in group[1:]])
                first["seenAt"] = group[0][5]
                first["deliveredAt"] = now
                self.db.execute("update items set delivered_at = coalesce(delivered_at, ?) where id = ?", (now, group[0][0]))
                out.append(first)
            self.db.commit()
            return out

    def done(self, item_id: str) -> None:
        """Handled: it and what was merged into it stay as tombstones (a redelivery is dropped)."""
        with self.lock:
            self.db.execute("update items set state = 'done', item = '{}' where id = ? or merged_into = ?", (item_id, item_id))
            self.db.commit()

    def failed(self, item_id: str) -> int:
        """One more failed try: back later, given up after MAX_TRIES. The tries so far."""
        with self.lock:
            row = self.db.execute("select tries from items where id = ?", (item_id,)).fetchone()
            tries = (int(row[0]) if row else 0) + 1
            state = "dead" if tries >= MAX_TRIES else "new"
            self.db.execute("update items set tries = ?, state = ?, next_at = ?, merged_into = '' where id = ?", (tries, state, now_ms() + RETRY_S * 1000 * tries, item_id))
            #-- what was merged into it comes back on its own
            self.db.execute("update items set merged_into = '' where merged_into = ?", (item_id,))
            if state == "dead":
                self.db.execute("update items set state = 'dead' where merged_into = ?", (item_id,))
            self.db.commit()
            return tries

    def later(self, item_id: str, seconds: int) -> None:
        """Back in `seconds`, its tries unchanged (it waits for AI credit: never given up for that)."""
        with self.lock:
            self.db.execute("update items set state = 'new', next_at = ?, merged_into = '' where id = ?", (now_ms() + seconds * 1000, item_id))
            self.db.execute("update items set merged_into = '' where merged_into = ?", (item_id,))
            self.db.commit()

    def waiting(self) -> int:
        with self.lock:
            return int(self.db.execute("select count(*) from items where state = 'new'").fetchone()[0])

    def prune(self) -> int:
        """Tombstones and given-up items past TOMBSTONE_S, and threads quiet that long."""
        cutoff = now_ms() - TOMBSTONE_S * 1000
        with self.lock:
            gone = self.db.execute("delete from items where state in ('done', 'dead') and seen_at < ?", (cutoff,)).rowcount
            self.db.execute("delete from threads where at < ?", (cutoff,))
            self.db.execute("delete from roots where at < ?", (cutoff,))
            self.db.execute("delete from answers where at < ?", (cutoff,))
            self.db.commit()
            return gone

    def close(self) -> None:
        with self.lock:
            self.db.close()
