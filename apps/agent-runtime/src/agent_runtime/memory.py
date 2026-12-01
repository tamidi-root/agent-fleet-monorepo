"""Hot memory on the agent's computer (design/agent-runtime-plan.md §6–§8).

Typed nodes (the ontology of §7.1) in a local SQLite file, written as ops; ops are flushed to the company's storage as
envelopes sealed through fleet-host (ops/<seq>.jsonl) and the manifest updated. Search is keyword-based here; vectors
come with the local embedding service. Knowledge documents (§8) go to knowledge/<slug>.md the same way.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
from dataclasses import dataclass

from .fleet import KeySocket
from .platform import Platform

NODE_TYPES = {
    "person", "agent", "team", "project", "milestone", "epic", "task_outcome", "issue", "release", "incident",
    "repository", "service", "component", "environment", "integration", "api",
    "decision", "requirement", "constraint", "convention", "preference", "assumption", "risk", "open_question",
    "procedure", "lesson", "term", "document", "review",
}
#-- always offered when they touch the conversation (§6 working set)
PINNED = {"preference", "person", "convention", "decision"}
SUMMARY_MAX = 400


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:64] or "note"


@dataclass
class Node:
    id: str
    type: str
    title: str
    summary: str
    confidence: float
    updated_at: int


def memory_context(tenant_id: str, agent_id: str, key: str) -> str:
    """Bound into every sealed memory object (mirrors contentContext in shared/common)."""
    return f"{tenant_id}/agent/{agent_id}/memory/{key}"


class Memory:
    def __init__(self, path: str) -> None:
        self.db = sqlite3.connect(path)
        self.db.executescript(
            """
            create table if not exists nodes (id text primary key, type text, title text, summary text, attrs text,
                refs text, confidence real, source text, updated_at integer, uses integer default 0);
            create table if not exists ops (seq integer primary key autoincrement, op text, flushed integer default 0);
            create table if not exists digests (id integer primary key autoincrement, thread text, role text, text text, at integer);
            create table if not exists meta (key text primary key, value text);
            """
        )
        self.db.commit()

    #-- writes are ops, applied at once ------------------------------------------------------------------------------

    def upsert(self, type: str, title: str, summary: str, confidence: float = 0.7, source: str = "", refs: list[str] | None = None) -> str | None:
        type = type.strip().lower()
        if type not in NODE_TYPES or not title.strip():
            return None
        node_id = f"{type}:{slug(title)}"
        now = int(time.time() * 1000)
        op = {"op": "upsert_node", "id": node_id, "type": type, "title": title.strip()[:200], "summary": summary.strip()[:SUMMARY_MAX], "confidence": confidence, "source": source, "refs": refs or [], "at": now}
        self.db.execute(
            "insert into nodes (id, type, title, summary, attrs, refs, confidence, source, updated_at) values (?, ?, ?, ?, '{}', ?, ?, ?, ?) "
            "on conflict(id) do update set summary = excluded.summary, confidence = max(confidence, excluded.confidence), refs = excluded.refs, updated_at = excluded.updated_at",
            (node_id, type, op["title"], op["summary"], json.dumps(op["refs"]), confidence, source, now),
        )
        self.db.execute("insert into ops (op) values (?)", (json.dumps(op),))
        self.db.commit()
        return node_id

    def digest(self, thread: str, role: str, text: str) -> None:
        self.db.execute("insert into digests (thread, role, text, at) values (?, ?, ?, ?)", (thread, role, text[:4000], int(time.time() * 1000)))
        self.db.commit()

    def history(self, thread: str, limit: int = 12) -> list[dict]:
        rows = self.db.execute("select role, text from digests where thread = ? order by id desc limit ?", (thread, limit)).fetchall()
        return [{"role": role, "text": text} for role, text in reversed(rows)]

    #-- reads: the working set ---------------------------------------------------------------------------------------

    def search(self, text: str, limit: int = 10) -> list[Node]:
        words = {word for word in re.findall(r"[\w']{3,}", text.lower())}
        rows = self.db.execute("select id, type, title, summary, confidence, updated_at from nodes").fetchall()
        scored = []
        for row in rows:
            node = Node(*row)
            hay = f"{node.title} {node.summary}".lower()
            score = sum(1 for word in words if word in hay) + (0.5 if node.type in PINNED else 0) + node.confidence * 0.2
            if score > 0.6:
                scored.append((score, node.updated_at, node))
        scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
        picked = [node for _, _, node in scored[:limit]]
        if picked:
            self.db.executemany("update nodes set uses = uses + 1 where id = ?", [(node.id,) for node in picked])
            self.db.commit()
        return picked

    def count(self) -> int:
        return self.db.execute("select count(*) from nodes").fetchone()[0]

    #-- flush to the company's storage -------------------------------------------------------------------------------

    def flush(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str) -> int:
        rows = self.db.execute("select seq, op from ops where flushed = 0 order by seq").fetchall()
        if not rows:
            return 0
        last = rows[-1][0]
        key = f"ops/{last}.jsonl"
        body = "\n".join(op for _, op in rows).encode()
        envelope = keys.seal(body, memory_context(tenant_id, agent_id, key))
        data = json.dumps(envelope).encode()
        upload = platform.call("POST", "/agent-runtime/memory/upload-url", {"key": key})
        platform.put_bytes(upload["url"], data)
        self.db.executemany("update ops set flushed = 1 where seq = ?", [(seq,) for seq, _ in rows])
        self.db.execute("insert into meta (key, value) values ('bytes', ?) on conflict(key) do update set value = cast(value as integer) + ?", (len(data), len(data)))
        self.db.commit()
        self._manifest(platform, last)
        return len(rows)

    def _manifest(self, platform: Platform, ops_after: int) -> None:
        current = platform.call("GET", "/agent-runtime/memory/manifest")
        config = platform.call("GET", "/agent-runtime/memory/config")
        embedding = config.get("embedding") or {}
        previous = (current or {}).get("manifest") or {}
        stored = self.db.execute("select value from meta where key = 'bytes'").fetchone()
        manifest = {
            "version": int(previous.get("version", 0)) + 1,
            **({"snapshot": previous["snapshot"]} if previous.get("snapshot") else {}),
            "opsAfter": ops_after,
            "nodes": self.count(),
            "bytes": int(stored[0]) if stored else 0,
            "embedModel": embedding.get("model", "none"),
            "embedDim": int(embedding.get("dim", 0) or 0),
        }
        platform.call("PUT", "/agent-runtime/memory/manifest", {"manifest": manifest, **({"ifMatch": current["etag"]} if (current or {}).get("etag") else {})})

    def write_document(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str, title: str, markdown: str) -> str:
        """A knowledge document (§8): sealed to the company key, in the agent's knowledge folder, pointed to from memory."""
        key = f"knowledge/{slug(title)}.md"
        envelope = keys.seal(markdown.encode(), memory_context(tenant_id, agent_id, key))
        upload = platform.call("POST", "/agent-runtime/memory/upload-url", {"key": key})
        platform.put_bytes(upload["url"], json.dumps(envelope).encode())
        self.upsert("document", title, f"Knowledge document {key}", 0.9, "extraction", [key])
        return key
