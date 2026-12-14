"""Hot memory on the agent's computer (design/agent-runtime-plan.md §6–§7).

`memory.db` is the hot store: typed nodes (the ontology of §7.1) with attributes, refs and a scope, relations between
them (§7.2), a full-text index (FTS5) and vectors (sqlite-vec, the company's embedding model). Every write is an op
(`upsert_node`, `add_edge`, `remove_edge`, `add_ref`, `retire_node`) carrying the resulting values, applied at once and
kept in a local log. Ops are flushed to the company's storage as envelopes sealed through fleet-host
(`ops/<seq>.jsonl`); compaction (§7.3) ends with a sealed snapshot (`snapshots/v<n>.json`) and a conditional manifest
write. A new computer restores the newest snapshot and the ops after it before it flushes anything, so sequence numbers
continue where the last computer stopped. Knowledge documents (§8) go to `knowledge/<slug>.md` the same way.
"""

from __future__ import annotations

import base64
import functools
import inspect
import json
import math
import re
import sqlite3
import struct
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import ontology
from .embedding import Embedder, EmbedError
from .fleet import KeySocket, KeySocketError
from .platform import Platform, PlatformError

#-- the ontology and the role profiles (ontology.py); re-exported for the modules that took them from here
NODE_TYPES, RELATIONS, ENTITY_TYPES = ontology.NODE_TYPES, ontology.RELATIONS, ontology.ENTITY_TYPES
SCOPES = {"agent", "project", "company"}
#-- recall without a project (design/multi-project-plan.md §5): only the agent's general and the company's entries.
#-- `ANY_PROJECT` instead: every entry (the secretary's company-wide work, the console's memory view)
GENERAL, ANY_PROJECT = "", None


@dataclass(frozen=True)
class Reach:
    """What a turn through one of the agent's own chat apps recalls (design/chat-socket-plan.md §4): the app's projects (or
    the one known), the general entries, and what that app holds: what was said through it while its project wasn't
    known yet. An app is in one organization's workspace, so nothing it holds reaches another app or any other work."""

    projects: frozenset[str]
    #-- the app's ref
    held_by: str = ""

#-- same type and same value here → the same node (§7.3 step 2)
NATURAL_KEYS = ("email", "url", "repo", "handle", "host")
STATUSES = {"active", "superseded", "retired"}
#-- who writes (design/agent-identity-trust-plan.md §5.4): the runtime itself (anything), the owner (through the agent:
#-- self and self_rule too, a channel identity trusted on their word), or the agent's model (neither of those)
WRITERS = ("system", "owner", "agent")
#-- attributes the model can't set through `attrs`: the runtime and the owner decide them
GUARDED_ATTRS = ("sensitivity", "trust", "verified_how", "verified_at", "verified_by", "trusted_projects")
#-- one node per account (by its title, channel:account_id), never merged by email: one person has many accounts
NO_NATURAL_KEY = {"channel_identity", "self"}
#-- never merged as duplicates by compaction: the owner's own, the runtime's records, the address book
NEVER_MERGED = ontology.OWNER_ONLY | ontology.TOOL_ONLY | {"channel_identity"}
#-- a self-observation fades slowly: what the agent learned about itself outlasts a month without use
SLOW_FADE = {"self_observation"}

SUMMARY_MAX = 240
#-- the standing rules in a prompt: at most this many, about this many characters (docs/shared-memory-plan.md)
STANDING_MAX = 8
STANDING_CHARS = 1300
#-- the hot layer: the last days' events in RAM
RECENT_DAYS, RECENT_MAX = 7, 3000
TITLE_MAX = 200
ATTR_MAX = 300
ATTRS_MAX = 20
NOTES_KEPT = 5
SNAPSHOT_FORMAT = 1
FILE_OPS_MAX = 2000
#-- what the key socket takes in one call (32MB, base64): beyond this a snapshot leaves its vectors out
SNAPSHOT_BYTES_MAX = 20 * 1024 * 1024
COMPACT_EVERY_OPS = 500
COMPACT_EVERY_MS = 24 * 3600_000
REFLECT_EVERY_MS = 7 * 24 * 3600_000
FADE_AFTER_DAYS = 30
#-- a past meeting, a kept promise, a closed follow-up (ontology.FADE_SOON)
FADE_SOON_AFTER_DAYS = 7
FADE_PER_DAY = 0.97
RETIRE_BELOW = 0.25
DIGEST_DAYS = 30
REF_MAX = 500
REFS_MAX = 12
#-- where a node came from, kept so the details can be read again later:
#--   mcp:<connector>/<tool> {arguments}   the connector call that read it (repeated with that connector's tool)
#--   https://…  ·  knowledge/<doc>.md      a page, or a knowledge document in the company's storage
#--   knowledge:<id>  ·  project:<id>        the company's knowledge item or project it came from (knowledge_read)
#--   task:<id>  ·  chat:<message id>       provenance only: the work or the conversation it was learned in
SOURCE_REF = re.compile(r"(mcp:[\w.-]+/[\w.-]+( \{.*\})?|https?://\S+|knowledge/[\w-]+\.md|(knowledge|project):[a-f0-9]{24}|task:[a-f0-9]{24}|chat:[\w:-]+)", re.S)
PROVENANCE = ("task:", "chat:")
RRF_K = 60
#-- a vector hit counts when it is this close to the query (the local e5 model scores unrelated text around 0.7)
VECTOR_FLOOR = {"multilingual-e5-small": 0.78}
VECTOR_FLOOR_DEFAULT = 0.3
DUPLICATE_SIMILARITY = 0.93
EMBED_BACKOFF_S = 600

SECRET = re.compile(
    r"(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r"|(?i:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,})"
)
STOP_WORDS = {
    "the", "and", "for", "with", "that", "this", "from", "what", "who", "how", "why", "when", "where", "are", "was", "were", "you", "your",
    "can", "should", "would", "could", "about", "into", "have", "has", "had", "not", "but", "our", "their", "them", "then", "than", "will",
    "please", "just", "also", "some", "any", "all", "its", "it's", "is", "be", "to", "of", "in", "on", "at", "or", "an", "a", "do", "does",
}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:64] or "note"


def mask(text: str) -> str:
    """Secrets never go into memory (§8.2 step 3)."""
    return SECRET.sub("[secret removed]", text)


def clean_refs(refs: Iterable[object] | None) -> list[str]:
    """Only sources of the forms above, without secrets, each once."""
    out: list[str] = []
    for ref in refs or []:
        text = mask(" ".join(str(ref).split()))[:REF_MAX] if isinstance(ref, str) else ""
        if text and SOURCE_REF.fullmatch(text) and text not in out:
            out.append(text)
    return out[:REFS_MAX]


def now_ms() -> int:
    return int(time.time() * 1000)


def memory_context(tenant_id: str, agent_id: str, key: str) -> str:
    """Bound into every sealed memory object (mirrors contentContext in shared/common)."""
    return f"{tenant_id}/agent/{agent_id}/memory/{key}"


class MemoryLocked(Exception):
    """The company's copy of this memory isn't readable with this computer's key yet: the owner's console hands it over."""


@dataclass
class Node:
    id: str
    type: str
    title: str
    summary: str
    confidence: float
    updated_at: int
    attrs: dict = field(default_factory=dict)
    refs: list = field(default_factory=list)
    scope: str = "agent"
    status: str = "active"
    uses: int = 0
    source: str = ""
    last_used: int | None = None
    #-- the project the entry belongs to ("" for the agent's general and the company's entries)
    project_id: str = ""
    #-- the chat app (its ref) that holds it: said through that app while its project wasn't known (Reach)
    held_by: str = ""
    #-- the shared layer it was read from (memory_layers.py: "company", "project:<id>"); "" in the agent's own memory
    layer: str = ""

    @property
    def ref(self) -> str:
        """How the agent's own memory names it: its id, or `<layer>/<id>` for a shared entry."""
        return f"{self.layer}/{self.id}" if self.layer else self.id

    @property
    def private(self) -> bool:
        return self.attrs.get("sensitivity") == "private"

    @property
    def sources(self) -> list[str]:
        """Refs the details can be read again from (not mere provenance)."""
        return [ref for ref in self.refs if not ref.startswith(PROVENANCE)]

    def protected(self, profile: ontology.Profile) -> bool:
        """Never faded for this role (§7.2a): its protected types; a promise, a risk or a follow-up only while open."""
        return self.type in profile.protected and (self.type not in ontology.WHILE_OPEN or ontology.is_open(self.attrs))

    def strength(self, profile: ontology.Profile = ontology.DEFAULT) -> float:
        """Confidence after fading (§7.3 step 5): unreinforced, unsourced claims lose some every day after a month; what
        is over (a past meeting, a kept promise, a closed follow-up) after a week."""
        if self.protected(profile) or self.sources:
            return self.confidence
        soon = self.type == "meeting" or (self.type in ontology.FADE_SOON and not ontology.is_open(self.attrs))
        grace = FADE_SOON_AFTER_DAYS if soon else FADE_AFTER_DAYS * (3 if self.type in SLOW_FADE else 1)
        idle_days = (now_ms() - max(self.updated_at or 0, self.last_used or 0)) / 86400_000 - grace
        return self.confidence * (FADE_PER_DAY ** idle_days if idle_days > 0 else 1.0)


NODE_COLUMNS = "id, type, title, summary, confidence, updated_at, attrs, refs, scope, status, uses, source, last_used, project_id, held_by"


def _node(row: tuple) -> Node:
    return Node(row[0], row[1], row[2], row[3], row[4], row[5], json.loads(row[6] or "{}"), json.loads(row[7] or "[]"), row[8], row[9], row[10], row[11], row[12], row[13] or "", row[14] or "")


def reaches(project_id: str, held_by: str, project: str | Reach | None) -> bool:
    """Whether recall for `project` may return an entry or an event of this project and holder: its own and the general
    ones (`ANY_PROJECT`: every project's). What an app holds is reached only by a turn through that app (a `Reach`)."""
    if held_by:
        return isinstance(project, Reach) and project.held_by == held_by
    if project is ANY_PROJECT or not project_id:
        return True
    return project_id in project.projects if isinstance(project, Reach) else project_id == project


def in_reach(node: Node, project: str | Reach | None) -> bool:
    return reaches(node.project_id, node.held_by, project)


def _pack(vector: list[float]) -> bytes:
    return struct.pack(f"{len(vector)}f", *vector)


def _unpack(blob: bytes) -> list[float]:
    return list(struct.unpack(f"{len(blob) // 4}f", blob))


def _int8(vector: list[float]) -> str:
    """A unit vector in a snapshot: int8 per dimension (a quarter of float32), plenty for nearest-neighbour search."""
    return base64.b64encode(bytes((max(-127, min(127, round(value * 127))) & 0xFF) for value in vector)).decode()


def _from_int8(text: str) -> list[float]:
    values = [(byte - 256 if byte > 127 else byte) / 127 for byte in base64.b64decode(text)]
    norm = math.sqrt(sum(value * value for value in values)) or 1.0
    return [value / norm for value in values]


def _locked(method: Callable) -> Callable:
    @functools.wraps(method)
    def locked(self, *args, **kwargs):
        with self.lock:
            return method(self, *args, **kwargs)

    return locked


def _serialized(cls: type) -> type:
    """Every method and property of the class under the instance's lock: the agent's runs and its chat use memory from
    different threads, and its database connection is shared (a method's statements and commit stay together)."""
    for name, value in list(vars(cls).items()):
        if isinstance(value, property) and value.fget:
            setattr(cls, name, property(_locked(value.fget), value.fset, value.fdel, value.__doc__))
        elif inspect.isfunction(value) and not name.startswith("__"):
            setattr(cls, name, _locked(value))
    return cls


@_serialized
class Memory:
    def __init__(self, path: str, log: Callable[[str], None] = lambda _: None) -> None:
        self.log = log
        #-- this computer's agent key, named in manifest writes once the restore is done (the platform then knows the
        #-- memory in storage opens with it)
        self.key_id: str | None = None
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.vectors = self._load_vec()
        self.embedder: Embedder | None = None
        #-- the agent's role decides what it puts first and keeps (ontology.py): set once its config is read
        self.profile = ontology.DEFAULT
        #-- this store is a shared layer's copy (memory_layers.py): its name. The agent's own memory: "", and `layers`, the
        #-- shared layers it reads, searched along with it (docs/shared-memory-plan.md)
        self.layer = ""
        self.layers: Any = None
        self.embed_model, self.embed_dim = "none", 0
        self._embed_failed_at = 0.0
        self._schema()
        #-- the hot layer: the last days' events across every channel, in RAM (searched by pattern and filters, no model)
        self.recent_events: list[dict] = self._load_recent()

    #-- the store ------------------------------------------------------------------------------------------------------

    def _load_vec(self) -> bool:
        try:
            import sqlite_vec

            self.db.enable_load_extension(True)
            sqlite_vec.load(self.db)
            self.db.enable_load_extension(False)
            return True
        except (ImportError, AttributeError, sqlite3.OperationalError):
            return False

    def _schema(self) -> None:
        columns = {row[1] for row in self.db.execute("pragma table_info(nodes)")}
        if columns and "n" not in columns:
            #-- the first runtime's table: everything in it is in the company's storage (flushed) or in the local op log
            #-- (not yet), so it is rebuilt by restoring
            self.db.execute("drop table nodes")
        self.db.executescript(
            """
            create table if not exists nodes (n integer primary key autoincrement, id text unique not null, type text not null,
                title text not null, summary text not null default '', attrs text not null default '{}', refs text not null default '[]',
                confidence real not null default 0.7, source text not null default '', scope text not null default 'agent',
                status text not null default 'active', created_at integer, updated_at integer, uses integer not null default 0,
                last_used integer, embedded integer not null default 0, notes text not null default '[]');
            create index if not exists nodes_type on nodes(type, status);
            create table if not exists edges (src text not null, rel text not null, dst text not null, confidence real not null default 0.7,
                source text not null default '', at integer, primary key (src, rel, dst));
            create index if not exists edges_dst on edges(dst);
            create virtual table if not exists nodes_fts using fts5(title, summary, body, tokenize = 'unicode61 remove_diacritics 2');
            create table if not exists ops (seq integer primary key autoincrement, op text, flushed integer default 0);
            create table if not exists digests (id integer primary key autoincrement, thread text, role text, text text, at integer);
            create table if not exists meta (key text primary key, value text);
            """
        )
        #-- the recent-activity layer: who said it, to whom, on which channel, for which project, what kind of event
        digest_columns = {row[1] for row in self.db.execute("pragma table_info(digests)")}
        for column, kind in (("channel", "text not null default ''"), ("sender", "text not null default ''"), ("receiver", "text not null default ''"),
                             ("project_id", "text not null default ''"), ("kind", "text not null default 'message'"), ("ref", "text not null default ''"),
                             ("private", "integer not null default 0")):
            if column not in digest_columns:
                self.db.execute(f"alter table digests add column {column} {kind}")
        node_columns = {row[1] for row in self.db.execute("pragma table_info(nodes)")}
        if "project_id" not in node_columns:
            self.db.execute("alter table nodes add column project_id text not null default ''")
        #-- held by a chat app while the project wasn't known (Reach); entries from before have none and stay as they are
        if "held_by" not in node_columns:
            self.db.execute("alter table nodes add column held_by text not null default ''")
        if "held_by" not in digest_columns:
            self.db.execute("alter table digests add column held_by text not null default ''")
        self.db.execute("create index if not exists nodes_project on nodes(project_id)")
        self.db.execute("create index if not exists nodes_held on nodes(held_by)")
        self.db.commit()

    def meta(self, key: str, default: str | None = None) -> str | None:
        row = self.db.execute("select value from meta where key = ?", (key,)).fetchone()
        return row[0] if row else default

    def set_meta(self, key: str, value: Any) -> None:
        #-- committed: an open write would hold the database's lock until some later commit, and be lost if the agent
        #-- stopped first
        self._set_meta(key, value)
        self.db.commit()

    def _set_meta(self, key: str, value: Any) -> None:
        """Within a method that commits its statements together."""
        self.db.execute("insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", (key, str(value)))

    @property
    def restored(self) -> bool:
        return self.meta("restored") == "1"

    def configure(self, embedder: Embedder | None, model: str, dim: int) -> None:
        """The agent's embedding model (fixed when it was set up). Vectors made with another model are dropped and remade."""
        self.embedder, self.embed_model, self.embed_dim = embedder, model, dim
        if not self.vectors or not dim:
            return
        if self.meta("embed_model") != model or self.meta("embed_dim") != str(dim):
            self.db.execute("drop table if exists vecs")
            self.db.execute("update nodes set embedded = 0")
            self._set_meta("embed_model", model)
            self._set_meta("embed_dim", dim)
        self.db.execute(f"create virtual table if not exists vecs using vec0(embedding float[{int(dim)}])")
        self.db.commit()

    @property
    def _has_vecs(self) -> bool:
        return self.vectors and bool(self.embed_dim) and self.db.execute("select 1 from sqlite_master where name = 'vecs'").fetchone() is not None

    #-- reads ----------------------------------------------------------------------------------------------------------

    def get(self, node_id: str) -> Node | None:
        row = self.db.execute(f"select {NODE_COLUMNS} from nodes where id = ?", (node_id,)).fetchone()
        return _node(row) if row else None

    def count(self) -> int:
        return self.db.execute("select count(*) from nodes where status = 'active'").fetchone()[0]

    def _followed(self, node_id: str) -> str:
        """The node an id means now: itself, or the node it was merged into."""
        for _ in range(5):
            node = self.get(node_id)
            if not node or node.status != "retired" or not node.attrs.get("_into"):
                break
            node_id = node.attrs["_into"]
        return node_id

    def resolve(self, type: str, title: str, attrs: dict | None = None, project_id: str = "", held_by: str = "") -> str:
        """The node a (type, title) means in a project ("": a general entry): the same id, a node it was merged into, or
        the same natural key there. A project's entry is `type:<project id>:slug`, so the same name in two projects is
        two entries; an older entry (`type:slug`) is the same one only when it belongs to the same project. An entry a
        chat app holds is `type:@<ref>:slug`: never the same as another app's, a project's or a general one."""
        plain = self._followed(f"{type}:{slug(title)}")
        if held_by:
            node_id = self._followed(f"{type}:@{held_by}:{slug(title)}")
            if self.get(node_id) or type in NO_NATURAL_KEY:
                return node_id
            for key in NATURAL_KEYS:
                value = (attrs or {}).get(key)
                if value:
                    row = self.db.execute(
                        f"select id from nodes where type = ? and status != 'retired' and held_by = ? and json_extract(attrs, '$.{key}') = ? limit 1", (type, held_by, str(value)),
                    ).fetchone()
                    if row:
                        return row[0]
            return node_id
        if project_id:
            node_id = self._followed(f"{type}:{project_id}:{slug(title)}")
            older = self.get(plain)
            if not self.get(node_id) and older and older.project_id == project_id and not older.held_by:
                node_id = plain
        else:
            older = self.get(plain)
            #-- a general entry never takes over a project's entry of the same name
            node_id = plain if not older or not (older.project_id or older.held_by) else self._followed(f"{type}:_:{slug(title)}")
        if self.get(node_id) or type in NO_NATURAL_KEY:
            return node_id
        for key in NATURAL_KEYS:
            value = (attrs or {}).get(key)
            if value:
                row = self.db.execute(
                    f"select id from nodes where type = ? and status != 'retired' and project_id = ? and held_by = '' and json_extract(attrs, '$.{key}') = ? limit 1", (type, project_id, str(value)),
                ).fetchone()
                if row:
                    return row[0]
        return node_id

    def ref_to_id(self, ref: str, project_id: str = "", held_by: str = "") -> str | None:
        """`type:Title` (or an id) as written by the model → a node id, existing or not: the project's (or the app's held)
        entry when there is one, else the general one."""
        if ":" not in ref:
            return None
        if self.get(ref):
            return ref
        type, title = ref.split(":", 1)
        type = type.strip().lower()
        if type not in NODE_TYPES or not title.strip():
            return None
        if project_id or held_by:
            mine = self.resolve(type, title.strip(), project_id=project_id, held_by=held_by)
            if self.get(mine):
                return mine
        return self.resolve(type, title.strip())

    def shared(self, project: str | Reach | None = ANY_PROJECT) -> list[tuple[str, "Memory"]]:
        """The shared layers' copies a recall for `project` reaches, the more specific first (none for a layer's copy)."""
        return self.layers.stores(project) if self.layers is not None and not self.layer else []

    def get_shared(self, ref: str) -> Node | None:
        """A shared entry by its `<layer>/<id>`."""
        if self.layers is None or "/" not in ref:
            return None
        name, _, node_id = ref.partition("/")
        store = self.layers.store(name)
        node = store.get(node_id) if store is not None else None
        if node:
            node.layer = name
        return node

    def shared_match(self, type: str, title: str, attrs: dict | None = None, project: str | Reach | None = GENERAL) -> Node | None:
        """The shared entry the agent's own memory would name with this type and title (or natural key), in the layers
        `project` reaches: one subject, one place (docs/shared-memory-plan.md, "Fit with today's extraction")."""
        for name, store in self.shared(project):
            node = store.get(store.resolve(type, title, attrs))
            if node and node.status == "active":
                node.layer = name
                return node
        return None

    def _store_of(self, node: Node) -> "Memory":
        return (self.layers.store(node.layer) if node.layer and self.layers is not None else None) or self

    def neighbours(self, node_id: str) -> list[tuple[str, str, Node]]:
        """(direction, relation, other node): out = this node → other, in = other → this node. An edge to a shared entry
        (`<layer>/<id>`) is followed into that layer's copy."""
        out = []
        for rel, dst in self.db.execute("select rel, dst from edges where src = ? and dst like '%/%'", (node_id,)).fetchall():
            other = self.get_shared(dst)
            if other:
                out.append(("out", rel, other))
        rows = self.db.execute(
            f"select 'out', e.rel, {', '.join('n.' + c.strip() for c in NODE_COLUMNS.split(','))} from edges e join nodes n on n.id = e.dst where e.src = ? "
            f"union all select 'in', e.rel, {', '.join('n.' + c.strip() for c in NODE_COLUMNS.split(','))} from edges e join nodes n on n.id = e.src where e.dst = ?",
            (node_id, node_id),
        ).fetchall()
        for row in rows:
            out.append((row[0], row[1], _node(row[2:])))
        if self.layer:
            for node in out:
                node[2].layer = self.layer
        return out

    def _fts_query(self, text: str) -> str:
        words = []
        for word in re.findall(r"\w{2,}", text.lower()):
            if word not in STOP_WORDS and word not in words:
                words.append(word)
        return " OR ".join(f'"{word}"*' for word in words[:32])

    def search(
        self, text: str, limit: int = 10, types: Iterable[str] | None = None, project: str | Reach | None = ANY_PROJECT, closed: bool = False, count_use: bool = True,
        private: bool = False, said_by: str = "", said_to: str = "",
    ) -> list[Node]:
        """Hybrid search (§6): full-text and vector hits fused by rank, then weighted by strength, recency, use and pinned
        types. Only active nodes unless `closed` (superseded ones too); what is private to the owner only when `private`
        (the agent is talking to the owner, verified). `project`: a project's id (its entries and the general ones),
        `GENERAL` (the general ones only), `ANY_PROJECT`, or a chat app's `Reach`. `said_by` / `said_to`: only entries learned from (or for) that
        person or agent (a part of the name or address).

        The shared layers the recall reaches (docs/shared-memory-plan.md) are searched along with the agent's own memory:
        one ranked list, each shared entry marked with its layer. One subject is listed once: a project's layer over the
        company's, and a shared entry over the agent's own of the same type and name (for a fact, the layer is the source)."""
        scored = self._scored(text, types, project, closed, private, said_by, said_to)
        for name, store in self.shared(project):
            for score, updated, node in store._scored(text, types, ANY_PROJECT, closed, False, said_by, said_to):
                node.layer = name
                scored.append((score, updated, node))
        if self.layers is not None and not self.layer:
            #-- the more specific wins: a project's layer (2), the company's (1), then the agent's own (0)
            rank = lambda node: 2 if node.layer.startswith("project:") else 1 if node.layer else 0  # noqa: E731
            best: dict[tuple[str, str], tuple[float, int, Node]] = {}
            for item in scored:
                subject = (item[2].type, slug(item[2].title))
                held = best.get(subject)
                if held is None or (rank(item[2]), item[0]) > (rank(held[2]), held[0]):
                    best[subject] = item
            scored = list(best.values())
        scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
        picked = [node for _, _, node in scored[:limit]]
        if picked and count_use:
            now = now_ms()
            for node in picked:
                store = self._store_of(node)
                store.db.execute("update nodes set uses = uses + 1, last_used = ? where id = ?", (now, node.id))
            for store in {id(self._store_of(node)): self._store_of(node) for node in picked}.values():
                store.db.commit()
        return picked

    def _scored(
        self, text: str, types: Iterable[str] | None, project: str | Reach | None, closed: bool, private: bool, said_by: str, said_to: str,
    ) -> list[tuple[float, int, Node]]:
        """This store's hits, scored (search)."""
        self.embed_pending()
        ranked: dict[int, float] = {}
        query = self._fts_query(text)
        if query:
            try:
                rows = self.db.execute("select rowid from nodes_fts where nodes_fts match ? order by rank limit 60", (query,)).fetchall()
            except sqlite3.OperationalError:
                rows = []
            for rank, (n,) in enumerate(rows):
                ranked[n] = ranked.get(n, 0.0) + 1 / (RRF_K + rank)
        for rank, n in enumerate(self._vector_hits(text)):
            ranked[n] = ranked.get(n, 0.0) + 1 / (RRF_K + rank)
        if not ranked:
            return []
        wanted = set(types or [])
        statuses = ("active", "superseded") if closed else ("active",)
        marks = ",".join("?" * len(ranked))
        rows = self.db.execute(f"select n, {NODE_COLUMNS} from nodes where n in ({marks})", list(ranked)).fetchall()
        now = now_ms()
        scored = []
        for row in rows:
            node = _node(row[1:])
            if node.status not in statuses or (wanted and node.type not in wanted) or not in_reach(node, project) or (node.private and not private):
                continue
            if (said_by and said_by.lower() not in str(node.attrs.get("said_by") or "").lower()) or (said_to and said_to.lower() not in str(node.attrs.get("said_to") or "").lower()):
                continue
            age_days = (now - (node.updated_at or now)) / 86400_000
            recency = 0.6 + 0.4 * math.exp(-age_days / 90)
            score = ranked[row[0]] * recency * (1 + 0.1 * math.log1p(node.uses)) * (0.5 + 0.5 * node.strength(self.profile)) * (1.2 if node.type in self.profile.pinned else 1.0)
            scored.append((score, node.updated_at or 0, node))
        return scored

    def _vector_hits(self, text: str, k: int = 60) -> list[int]:
        if not self.embedder or not self._has_vecs or not text.strip() or time.time() - self._embed_failed_at < EMBED_BACKOFF_S:
            return []
        try:
            vector = self.embedder.embed([text[:2000]], query=True)[0]
        except EmbedError as error:
            self._embed_failed(error)
            return []
        rows = self.db.execute("select rowid, distance from vecs where embedding match ? and k = ?", (_pack(vector), k)).fetchall()
        #-- unit vectors: L2 distance → cosine similarity
        hits = [(n, 1 - distance * distance / 2) for n, distance in rows]
        if not hits:
            return []
        best = max(similarity for _, similarity in hits)
        floor = max(VECTOR_FLOOR.get(self.embed_model, VECTOR_FLOOR_DEFAULT), best - 0.12)
        return [n for n, similarity in hits if similarity >= floor]

    def working_set(self, text: str, limit: int = 8, project: str | Reach | None = ANY_PROJECT, private: bool = False) -> list[Node]:
        """What goes into a prompt (§6): the top hits, then what they link to that matters for work (link distance 1):
        the people, projects and systems they name, and the pinned claims about them. Private nodes only when `private`.
        Links are followed only to entries the same `project` reaches, so a person on two projects pulls in neither's."""
        hits = self.search(text, limit=limit, project=project, private=private)
        picked = {node.ref: node for node in hits}
        near = self.profile.near | self.profile.pinned
        for node in hits[:4]:
            for _, _, other in self._store_of(node).neighbours(node.id):
                if len(picked) >= limit + 4:
                    break
                if other.ref not in picked and other.status == "active" and other.type in near and (private or not other.private) and in_reach(other, project):
                    picked[other.ref] = other
        return list(picked.values())

    def standing(self, text: str, project: str | Reach | None = ANY_PROJECT, limit: int = STANDING_MAX, budget: int = STANDING_CHARS) -> str:
        """The standing rules for a piece of work (docs/shared-memory-plan.md, "Prompts"): the entries the company's and the
        work's project's knowledge marks as rules for all work there, the role's pinned types first, then the most
        relevant to the work; at most `limit`, about `budget` characters. The rest are left to search."""
        found: list[Node] = []
        for name, store in self.shared(project):
            for row in store.db.execute(f"select {NODE_COLUMNS} from nodes where status = 'active' and json_extract(attrs, '$.standing') = 'yes'").fetchall():
                node = _node(row)
                node.layer = name
                found.append(node)
        if not found:
            return ""
        relevant = {node.ref: rank for rank, node in enumerate(self.search(text, limit=40, project=project))}
        found.sort(key=lambda node: (node.type not in self.profile.pinned, relevant.get(node.ref, 999), node.layer == "company", node.title))
        lines, size = [], 0
        for node in found[:limit]:
            line = f"- {node.title}: {node.summary}" + (" (the company)" if node.layer == "company" else "")
            if lines and size + len(line) > budget:
                break
            lines.append(line)
            size += len(line)
        return "\n".join(lines)

    def render(self, nodes: list[Node], summary_max: int = SUMMARY_MAX, source: Callable[[str], str] = lambda ref: ref) -> str:
        """Nodes as prompt lines, each with its relations (so the model sees the graph, not loose facts) and where its
        details can be read again (`source` words a ref for the reader, e.g. as a tool it can call now)."""
        lines = []
        for node in nodes:
            #-- a private neighbour is named only next to a private node (which only reaches the owner)
            links = [f"{rel} → {other.title}" if direction == "out" else f"{other.title} {rel} this" for direction, rel, other in self._store_of(node).neighbours(node.id)[:4]
                     if other.status != "retired" and (node.private or not other.private)]
            closed = " (superseded)" if node.status == "superseded" else ""
            marks = "".join(f" ({mark})" for mark in (("private: the owner only" if node.private else ""), (f"trust: {node.attrs['trust']}" if node.type == "channel_identity" and node.attrs.get("trust") else "")) if mark)
            where = f" ({'the company' if node.layer == 'company' else 'the project'}'s memory)" if node.layer else ""
            lines.append(f"- [{node.type}] {node.title}{closed}{marks}{where}: {node.summary[:summary_max]}" + (f" ({'; '.join(links)})" if links else ""))
            if node.sources:
                #-- the newest source: enough to read the details again
                lines.append("  source: " + source(node.sources[-1]))
        return "\n".join(lines)

    #-- writes: ops, applied at once -----------------------------------------------------------------------------------

    def _record(self, op: dict) -> dict:
        op = {**op, "at": op.get("at") or now_ms()}
        seq = self.db.execute("insert into ops (op) values ('{}')").lastrowid
        op["seq"] = seq
        self.db.execute("update ops set op = ? where seq = ?", (json.dumps(op, ensure_ascii=False), seq))
        self._apply(op)
        return op

    def upsert(
        self, type: str, title: str, summary: str, confidence: float = 0.7, source: str = "", refs: list[str] | None = None,
        attrs: dict | None = None, scope: str | None = None, status: str | None = None, sensitivity: str | None = None, writer: str = "system",
        project_id: str = "", held_by: str = "",
    ) -> str | None:
        """A node by its type and title (or natural key): created, or updated field by field; refs add up. `held_by`: a
        chat app's ref, for what was said through it while its project wasn't known (it takes no project). Returns its id,
        or None when it isn't written: an unknown type, no title, or a type this writer may not write (`writer`: the
        runtime, the owner through the agent, or the agent's model; §5.4 of the identity plan)."""
        type = str(type or "").strip().lower()
        title = mask(" ".join(str(title or "").split()))[:TITLE_MAX]
        writer = writer if writer in WRITERS else "agent"
        if type not in NODE_TYPES or not title:
            return None
        if writer != "system" and (type in ontology.TOOL_ONLY or (writer == "agent" and type in ontology.OWNER_ONLY)):
            self.log(f"memory: a {type} isn't written by the {writer}")
            return None
        summary = mask(str(summary or "").strip())[:SUMMARY_MAX]
        clean = {str(key)[:40]: mask(str(value))[:ATTR_MAX] for key, value in (attrs or {}).items() if str(key).strip() and not str(key).startswith("_") and value not in (None, "")}
        clean = dict(list(clean.items())[:ATTRS_MAX])
        confidence = max(0.0, min(1.0, float(confidence)))
        refs = clean_refs(refs)
        #-- a project's entry has its project; a general one (the agent's, the company's) has none
        held_by = str(held_by or "")
        project_id = str(project_id or "") if scope not in ("agent", "company") and not held_by else ""
        if project_id:
            scope = "project"
        elif scope == "project" or held_by:
            scope = "agent"
        node_id = self.resolve(type, title, clean, project_id, held_by)
        existing = self.get(node_id)
        clean = self._guard(type, existing, clean, sensitivity, writer)
        if existing:
            merged_attrs = {**existing.attrs, **clean}
            if existing.status == "retired":
                #-- named again: back in use
                merged_attrs = {key: value for key, value in merged_attrs.items() if not key.startswith("_")}
            merged_refs = (existing.refs + [ref for ref in refs if ref not in existing.refs])[-REFS_MAX:]
            values = {
                "title": existing.title,
                "summary": summary or existing.summary,
                "attrs": merged_attrs,
                "refs": merged_refs,
                "confidence": max(existing.confidence, confidence),
                "source": source or existing.source,
                "scope": scope if scope in SCOPES else existing.scope,
                "status": status if status in STATUSES else ("active" if existing.status == "retired" else existing.status),
            }
            unchanged = all(values[key] == getattr(existing, key) for key in values)
            if unchanged:
                #-- said again: reinforced (fading starts over), no op
                self.db.execute("update nodes set last_used = ? where id = ?", (now_ms(), node_id))
                self.db.commit()
                return node_id
            if summary and existing.summary and summary != existing.summary:
                #-- the earlier wording is kept locally for compaction's re-summary (§7.3 step 4)
                notes = json.loads(self.db.execute("select notes from nodes where id = ?", (node_id,)).fetchone()[0] or "[]")
                self.db.execute("update nodes set notes = ? where id = ?", (json.dumps((notes + [existing.summary])[-NOTES_KEPT:], ensure_ascii=False), node_id))
        else:
            values = {
                "title": title, "summary": summary, "attrs": clean, "refs": refs, "confidence": confidence,
                "source": source, "scope": scope if scope in SCOPES else "agent", "status": status if status in STATUSES else "active",
            }
        if not existing or existing.project_id != project_id:
            values["project_id"] = project_id
        if not existing or existing.held_by != held_by:
            values["held_by"] = held_by
        self._record({"op": "upsert_node", "id": node_id, "type": type, **values})
        self.db.commit()
        return node_id

    def _guard(self, type: str, existing: Node | None, attrs: dict, sensitivity: str | None, writer: str) -> dict:
        """The attributes as this writer may set them: sensitivity and a channel identity's trust are the runtime's and the
        owner's; private stays private unless they open it; a trusted binding isn't moved to another account or email by
        the model (it may only lower its trust: suspect, revoked)."""
        before = existing.attrs if existing else {}
        out = {key: value for key, value in attrs.items() if key not in GUARDED_ATTRS}
        wanted = str(sensitivity or attrs.get("sensitivity") or "").strip().lower()
        if wanted in ontology.SENSITIVITIES:
            if before.get("sensitivity") == "private" and wanted != "private" and writer == "agent":
                wanted = "private"
            out["sensitivity"] = wanted
        if type != "channel_identity":
            for key in GUARDED_ATTRS[1:]:
                if key in attrs and writer != "agent":
                    out[key] = attrs[key]
            return out
        trust = str(attrs.get("trust") or "").strip().lower()
        if writer == "system":
            out.update({key: attrs[key] for key in GUARDED_ATTRS[1:] if key in attrs})
        elif writer == "owner" and trust in ("verified", "trusted"):
            #-- learned from what the owner said: who the account is (verified); trust for work on a project is only ever
            #-- given with vouch_for, naming the projects (design/trust-levels-plan.md)
            out.update({"trust": "verified", "verified_how": "owner", "verified_at": time.strftime("%Y-%m-%d"), "verified_by": "owner"})
        elif trust in ("suspect", "revoked") or (trust and not existing):
            #-- the model lowers trust, or records what it was told (never trusted on its own word)
            out["trust"] = trust if trust in ("suspect", "revoked") else "unverified"
            if not existing:
                out["verified_how"] = "self_claimed"
        elif not existing:
            out.update({"trust": "unverified", "verified_how": "self_claimed"})
        if before.get("trust") in ("verified", "trusted") and writer == "agent":
            for key in ("email", "account_id", "channel"):
                if before.get(key):
                    out[key] = before[key]
        return out

    def relate(self, src: str, rel: str, dst: str, confidence: float = 0.7, source: str = "") -> bool:
        """A relation between two entries of this store; from the agent's own entry, also to a shared one (`<layer>/<id>`):
        kept here, never in the layer (a shared entry never points into anyone's own memory)."""
        rel = str(rel or "").strip().lower()
        src_node, dst_node = self.get(src), (self.get(dst) or self.get_shared(dst))
        if rel not in RELATIONS or not src_node or not dst_node or src == dst:
            return False
        src, dst = self._followed(src), (dst if dst_node.layer else self._followed(dst))
        row = self.db.execute("select confidence from edges where src = ? and rel = ? and dst = ?", (src, rel, dst)).fetchone()
        if row and row[0] >= confidence:
            return True
        self._record({"op": "add_edge", "src": src, "rel": rel, "dst": dst, "confidence": max(0.0, min(1.0, float(confidence))), "source": source})
        self.db.commit()
        return True

    def unrelate(self, src: str, rel: str, dst: str) -> None:
        if self.db.execute("select 1 from edges where src = ? and rel = ? and dst = ?", (src, rel, dst)).fetchone():
            self._record({"op": "remove_edge", "src": src, "rel": rel, "dst": dst})
            self.db.commit()

    def add_ref(self, node_id: str, ref: str) -> None:
        node = self.get(node_id)
        ref = (clean_refs([ref]) or [""])[0]
        if node and ref and ref not in node.refs:
            self._record({"op": "add_ref", "id": node_id, "ref": ref})
            self.db.commit()

    def retire_work_log(self) -> int:
        """Once each: entries written before memory kept only pointers are retired: task_outcome (what a task did, its files,
        tests and open criteria) and review (with the reviewer's feedback). The task board has the work; new entries only
        point to it (TaskLoop.note_task, the review's track record)."""
        retired = 0
        for flag, type, reason in (("work_log_retired", "task_outcome", "a task's details are on the task board, not in memory"),
                                   ("reviews_retired", "review", "a review's feedback is on the task board; memory keeps the track record")):
            if self.meta(flag):
                continue
            old = [node.id for _, node in self._active(f"type = '{type}' and json_extract(attrs, '$.task_id') is null")]
            for node_id in old:
                self.retire(node_id, reason)
            self._set_meta(flag, "1")
            self.db.commit()
            retired += len(old)
        return retired

    def retire(self, node_id: str, reason: str, into: str | None = None) -> None:
        """Out of search and the working set; kept (with where it went, when merged) so old names still resolve."""
        node = self.get(node_id)
        if node and node.status != "retired" and into != node_id:
            self._record({"op": "retire_node", "id": node_id, "reason": reason[:200], **({"into": into} if into and self.get(into) else {})})
            self.db.commit()

    #-- applying an op (the same for a write here and a replay from storage) ----------------------------------------------

    def _apply(self, op: dict) -> None:
        kind, at = op.get("op"), int(op.get("at") or now_ms())
        if kind == "upsert_node":
            if op.get("type") not in NODE_TYPES or not isinstance(op.get("id"), str):
                return
            row = self.db.execute("select n, title, summary from nodes where id = ?", (op["id"],)).fetchone()
            fields = {key: op[key] for key in ("title", "summary", "confidence", "source", "scope", "status", "project_id", "held_by") if key in op and op[key] is not None}
            fields.update({key: json.dumps(op[key], ensure_ascii=False) for key in ("attrs", "refs") if isinstance(op.get(key), (dict, list))})
            if not row:
                fields.setdefault("title", op["id"].split(":", 1)[-1])
                columns = ["id", "type", "created_at", "updated_at", *fields]
                n = self.db.execute(
                    f"insert into nodes ({', '.join(columns)}) values ({', '.join('?' * len(columns))})", [op["id"], op["type"], at, at, *fields.values()],
                ).lastrowid
            else:
                n = row[0]
                changed_text = fields.get("title", row[1]) != row[1] or fields.get("summary", row[2]) != row[2]
                sets = ", ".join(f"{key} = ?" for key in fields)
                self.db.execute(f"update nodes set {sets}{', ' if sets else ''}updated_at = ?{', embedded = 0' if changed_text else ''} where n = ?", [*fields.values(), at, n])
            self._index(n)
        elif kind == "add_edge":
            if op.get("rel") in RELATIONS and op.get("src") and op.get("dst"):
                self.db.execute(
                    "insert into edges (src, rel, dst, confidence, source, at) values (?, ?, ?, ?, ?, ?) "
                    "on conflict(src, rel, dst) do update set confidence = excluded.confidence, source = excluded.source, at = excluded.at",
                    (op["src"], op["rel"], op["dst"], float(op.get("confidence", 0.7)), str(op.get("source", "")), at),
                )
        elif kind == "remove_edge":
            self.db.execute("delete from edges where src = ? and rel = ? and dst = ?", (op.get("src"), op.get("rel"), op.get("dst")))
        elif kind == "add_ref":
            row = self.db.execute("select refs from nodes where id = ?", (op.get("id"),)).fetchone()
            if row:
                refs = json.loads(row[0] or "[]")
                if op.get("ref") not in refs:
                    self.db.execute("update nodes set refs = ?, updated_at = ? where id = ?", (json.dumps(refs + [op["ref"]], ensure_ascii=False), at, op["id"]))
        elif kind == "retire_node":
            row = self.db.execute("select attrs, uses from nodes where id = ?", (op.get("id"),)).fetchone()
            if not row:
                return
            into = op.get("into")
            attrs = {**json.loads(row[0] or "{}"), "_reason": str(op.get("reason", "")), **({"_into": into} if into else {})}
            self.db.execute("update nodes set status = 'retired', attrs = ?, updated_at = ? where id = ?", (json.dumps(attrs, ensure_ascii=False), at, op["id"]))
            if into:
                #-- a merge: its relations and use move to the node it went into
                for src, rel, dst, confidence, source, edge_at in self.db.execute("select src, rel, dst, confidence, source, at from edges where src = ? or dst = ?", (op["id"], op["id"])).fetchall():
                    src2, dst2 = (into if src == op["id"] else src), (into if dst == op["id"] else dst)
                    if src2 != dst2:
                        self.db.execute("insert or ignore into edges (src, rel, dst, confidence, source, at) values (?, ?, ?, ?, ?, ?)", (src2, rel, dst2, confidence, source, edge_at))
                self.db.execute("delete from edges where src = ? or dst = ?", (op["id"], op["id"]))
                self.db.execute("update nodes set uses = uses + ? where id = ?", (row[1] or 0, into))

    def _index(self, n: int) -> None:
        row = self.db.execute("select type, title, summary, attrs from nodes where n = ?", (n,)).fetchone()
        attrs = json.loads(row[3] or "{}")
        body = " ".join([row[0].replace("_", " "), *(str(value) for key, value in attrs.items() if not key.startswith("_"))])
        self.db.execute("delete from nodes_fts where rowid = ?", (n,))
        self.db.execute("insert into nodes_fts (rowid, title, summary, body) values (?, ?, ?, ?)", (n, row[1], row[2], body))

    #-- vectors ---------------------------------------------------------------------------------------------------------

    def _embed_failed(self, error: Exception) -> None:
        self._embed_failed_at = time.time()
        self.log(f"memory vectors paused for {EMBED_BACKOFF_S // 60} minutes: {error}")

    def embed_pending(self, limit: int = 64) -> int:
        """Vectors for nodes written since the last call (batched: one model call per batch)."""
        if not self.embedder or not self._has_vecs or time.time() - self._embed_failed_at < EMBED_BACKOFF_S:
            return 0
        done = 0
        while done < limit:
            rows = self.db.execute("select n, type, title, summary from nodes where embedded = 0 and status != 'retired' limit 32").fetchall()
            if not rows:
                break
            try:
                vectors = self.embedder.embed([f"{type.replace('_', ' ')}: {title}. {summary}" for _, type, title, summary in rows])
            except EmbedError as error:
                self._embed_failed(error)
                break
            for (n, *_), vector in zip(rows, vectors):
                self.db.execute("delete from vecs where rowid = ?", (n,))
                self.db.execute("insert into vecs (rowid, embedding) values (?, ?)", (n, _pack(vector)))
                self.db.execute("update nodes set embedded = 1 where n = ?", (n,))
            self.db.commit()
            done += len(rows)
        return done

    def _vector_of(self, n: int) -> list[float] | None:
        if not self._has_vecs:
            return None
        row = self.db.execute("select embedding from vecs where rowid = ?", (n,)).fetchone()
        return _unpack(row[0]) if row else None

    #-- conversation digests (30 days) ------------------------------------------------------------------------------------

    def digest(self, thread: str, role: str, text: str, sender: str = "", receiver: str = "", project: str = "", kind: str = "message", ref: str = "",
               private: bool = False, held_by: str = "") -> None:
        """A message (or a work event) on a thread, kept 30 days; the last RECENT_DAYS also in RAM for recent(). `sender`
        and `receiver`: who, as "Name <email or id>", "the owner" or an agent's name; `project`: the project's id, if any;
        `held_by`: the chat app it was said through while its project wasn't known (then it has no project)."""
        at = now_ms()
        channel = thread.split(":", 1)[0] if ":" in thread else "agent"
        held_by = "" if project else str(held_by or "")
        row = {"thread": thread, "role": role, "text": text[:4000], "at": at, "channel": channel, "sender": sender, "receiver": receiver,
               "project_id": project or "", "kind": kind, "ref": ref, "private": bool(private), "held_by": held_by}
        self.db.execute("insert into digests (thread, role, text, at, channel, sender, receiver, project_id, kind, ref, private, held_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (thread, role, row["text"], at, channel, sender, receiver, row["project_id"], kind, ref, int(private), held_by))
        self.db.commit()
        self.recent_events.append(row)
        cutoff = at - RECENT_DAYS * 86400_000
        if len(self.recent_events) > RECENT_MAX or (self.recent_events and self.recent_events[0]["at"] < cutoff):
            self.recent_events = [event for event in self.recent_events[-RECENT_MAX:] if event["at"] >= cutoff]

    def _load_recent(self) -> list[dict]:
        rows = self.db.execute(
            "select thread, role, text, at, channel, sender, receiver, project_id, kind, ref, private, held_by from digests where at >= ? order by id desc limit ?",
            (now_ms() - RECENT_DAYS * 86400_000, RECENT_MAX)).fetchall()
        keys = ("thread", "role", "text", "at", "channel", "sender", "receiver", "project_id", "kind", "ref", "private", "held_by")
        return [{**dict(zip(keys, row)), "private": bool(row[10])} for row in reversed(rows)]

    def recent(
        self, pattern: str = "", sender: str = "", receiver: str = "", who: str = "", project: str | Reach | None = ANY_PROJECT, channel: str = "", kind: str = "",
        days: float = RECENT_DAYS, limit: int = 20, private: bool = False, not_thread: str = "",
    ) -> list[dict]:
        """The hot layer, newest first: events of the last `days` whose text matches `pattern` (a regular expression, case
        ignored; plain text when it isn't one), filtered by `sender`, `receiver` or `who` (either; a part of the name or
        address), `channel`, `kind` and `project` (its own events and the general ones; ANY_PROJECT: all). Private events
        (the owner's 1:1 with the secretary) only when `private`."""
        try:
            matcher = re.compile(pattern[:200], re.IGNORECASE) if pattern else None
        except re.error:
            matcher = re.compile(re.escape(pattern[:200]), re.IGNORECASE)
        since = now_ms() - days * 86400_000
        wanted = {name: str(value).lower() for name, value in (("sender", sender), ("receiver", receiver), ("who", who)) if value}
        out = []
        for event in reversed(self.recent_events):
            if event["at"] < since:
                break
            if (event["private"] and not private) or (not_thread and event["thread"] == not_thread) or (channel and event["channel"] != channel) or (kind and event["kind"] != kind):
                continue
            if not reaches(event["project_id"], event.get("held_by") or "", project):
                continue
            if "sender" in wanted and wanted["sender"] not in event["sender"].lower():
                continue
            if "receiver" in wanted and wanted["receiver"] not in event["receiver"].lower():
                continue
            if "who" in wanted and wanted["who"] not in (event["sender"] + " " + event["receiver"]).lower():
                continue
            if matcher and not matcher.search(event["text"]):
                continue
            out.append(event)
            if len(out) >= limit:
                break
        return out

    def context(self, sender: Any, thread: str, project: str | Reach | None, query: str, limit: int = 8, zone: str = "") -> dict:
        """What a turn knows when it starts (the agent turn's one memory call): the entries relevant to the message, and
        what happened lately with the sender elsewhere (other conversations, the work). The privacy rule is here, once:
        what is private to the tenant owner comes along only when the tenant owner, verified, is the sender; someone
        unverified gets nothing. `zone`: the sender's confirmed time zone, the one the times are shown in (else UTC)."""
        known = bool(getattr(sender, "known", False))
        if not known:
            return {"working_set": [], "lately": ""}
        private = bool(getattr(sender, "owner", False))
        who = "the owner" if private else (getattr(sender, "email", "") or getattr(sender, "account_id", ""))
        working = self.working_set(query, limit=limit, project=project, private=private)
        events = self.recent(who=who, project=ANY_PROJECT if private else project, not_thread=thread, days=3, limit=6, private=private) if who else []
        lines = self.render_recent(events, 160, zone) if events else ""
        return {"working_set": working, "lately": f"Lately with them elsewhere (other conversations, the work; for context, don't recite it):\n{lines}" if lines else ""}

    @staticmethod
    def render_recent(events: list[dict], text_max: int = 200, zone: str = "") -> str:
        """Events as short lines, oldest first: when, where, who to whom, what. The times are in `zone` (an IANA name: the
        reader's time zone), else in UTC, each labelled with its zone: a time quoted to a person is never a bare UTC one."""
        try:
            local = ZoneInfo(zone) if zone else None
        except (ZoneInfoNotFoundError, ValueError):
            local = None
        lines = []
        for event in reversed(events):
            if local:
                when = datetime.fromtimestamp(event["at"] / 1000, local).strftime("%m-%d %H:%M %Z")
            else:
                when = time.strftime("%m-%d %H:%M UTC", time.gmtime(event["at"] / 1000))
            who = event["sender"] or ("me" if event["role"] == "assistant" else "?")
            to = f" → {event['receiver']}" if event["receiver"] else ""
            what = " ".join(event["text"].split())[:text_max]
            lines.append(f"- {when} {event['channel']}{'' if event['kind'] == 'message' else ' ' + event['kind']}: {who}{to}: {what}"
                         + (f" ({event['ref']})" if event["ref"] else ""))
        return "\n".join(lines)

    def said_since(self, thread: str, since_ms: int, limit: int = 12) -> list[dict]:
        """What was said on a thread after a moment (a message that waited: what came after it)."""
        rows = self.db.execute("select role, text from digests where thread = ? and at > ? order by id limit ?", (thread, since_ms, limit)).fetchall()
        return [{"role": role, "text": text} for role, text in rows]

    def history(self, thread: str, limit: int = 12) -> list[dict]:
        rows = self.db.execute("select role, text from digests where thread = ? order by id desc limit ?", (thread, limit)).fetchall()
        return [{"role": role, "text": text} for role, text in reversed(rows)]

    #-- the company's storage: flush, restore, snapshot -------------------------------------------------------------------

    def pending(self) -> int:
        return self.db.execute("select count(*) from ops where flushed = 0").fetchone()[0]

    def last_seq(self) -> int:
        """The newest op's number: written here, or (after a restore) stored by the computer before."""
        row = self.db.execute("select seq from sqlite_sequence where name = 'ops'").fetchone()
        return int(row[0]) if row else 0

    def ops_since_snapshot(self) -> int:
        return max(0, self.last_seq() - int(self.meta("snapshot_seq", "0") or 0))

    def _seal_upload(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str, key: str, body: bytes) -> int:
        envelope = keys.seal(body, memory_context(tenant_id, agent_id, key))
        data = json.dumps(envelope).encode()
        upload = platform.call("POST", "/agent-runtime/memory/upload-url", {"key": key})
        platform.put_bytes(upload["url"], data)
        return len(data)

    def _download_open(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str, key: str) -> bytes:
        signed = platform.call("POST", "/agent-runtime/memory/download-url", {"key": key})
        envelope = json.loads(platform.get_bytes(signed["url"]))
        try:
            return keys.open(envelope, memory_context(tenant_id, agent_id, key))
        except KeySocketError as error:
            raise MemoryLocked(f"{key}: {error}") from error

    def flush(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str) -> int:
        """Unflushed ops to `ops/<last seq>.jsonl`, then the manifest. Nothing goes out before the restore: a new
        computer's sequence numbers would overwrite the last computer's files."""
        if not self.restored:
            return 0
        total = 0
        while True:
            rows = self.db.execute("select seq, op from ops where flushed = 0 order by seq limit ?", (FILE_OPS_MAX,)).fetchall()
            if not rows:
                break
            last = rows[-1][0]
            size = self._seal_upload(platform, keys, tenant_id, agent_id, f"ops/{last}.jsonl", "\n".join(op for _, op in rows).encode())
            self.db.executemany("update ops set flushed = 1 where seq = ?", [(seq,) for seq, _ in rows])
            self._set_meta("bytes", int(self.meta("bytes", "0") or 0) + size)
            self.db.commit()
            total += len(rows)
        if total:
            self._manifest(platform)
        return total

    def _manifest(self, platform: Platform, attempt: int = 0) -> None:
        current = platform.call("GET", "/agent-runtime/memory/manifest") or {}
        previous = current.get("manifest") or {}
        snapshot = self.meta("snapshot_key")
        manifest = {
            "version": int(self.meta("snapshot_version", "0") or 0) if snapshot else int(previous.get("version", 0)),
            **({"snapshot": snapshot} if snapshot else {}),
            "opsAfter": int(self.meta("snapshot_seq", "0") or 0) if snapshot else 0,
            "nodes": self.count(),
            "bytes": int(self.meta("bytes", "0") or 0),
            "embedModel": self.embed_model,
            "embedDim": int(self.embed_dim),
        }
        try:
            platform.call("PUT", "/agent-runtime/memory/manifest", {
                "manifest": manifest, **({"ifMatch": current["etag"]} if current.get("etag") else {}), **({"keyId": self.key_id} if self.key_id else {}),
            })
        except PlatformError as error:
            #-- someone wrote it in between (another flush of this agent): read it again, once
            if error.status in (409, 412) and attempt == 0:
                self._manifest(platform, 1)
            else:
                raise

    def _list_ops(self, platform: Platform) -> list[tuple[int, str, int]]:
        found, after = [], None
        while True:
            page = platform.call("POST", "/agent-runtime/memory/list", {"prefix": "ops/", **({"after": after} if after else {})})
            for item in page.get("items") or []:
                matched = re.fullmatch(r"ops/(\d+)\.jsonl", item["key"])
                if matched:
                    found.append((int(matched.group(1)), item["key"], int(item.get("size") or 0)))
            if not page.get("truncated") or not page.get("items"):
                break
            after = page["items"][-1]["key"]
        return sorted(found)

    def restore(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str, handed_over: bool = False) -> int:
        """Rebuilds memory.db from the company's storage: the newest snapshot, then the ops after it, then this computer's
        own unflushed ops (renumbered after the last stored one). Everything is opened before anything changes here, so a
        file this computer's key can't open yet (raises MemoryLocked) leaves memory.db as it was. Once the memory was
        handed over to this key, a file that still doesn't open is damaged: it is skipped. Returns the nodes."""
        current = platform.call("GET", "/agent-runtime/memory/manifest") or {}
        manifest = current.get("manifest") or {}
        stored_ops = self._list_ops(platform)

        def opened_or_skipped(key: str) -> bytes | None:
            try:
                return self._download_open(platform, keys, tenant_id, agent_id, key)
            except MemoryLocked:
                if not handed_over:
                    raise
                self.log(f"memory: {key} doesn't open, even handed over to this key; skipped")
                return None

        state, after = None, 0
        if manifest.get("snapshot"):
            body = opened_or_skipped(manifest["snapshot"])
            state = json.loads(body) if body else None
            after = int(manifest.get("opsAfter") or 0)
        replay = [(seq, key, size) for seq, key, size in stored_ops if seq > after]
        opened = [(seq, body) for seq, key, _ in replay if (body := opened_or_skipped(key)) is not None]
        local = [json.loads(op) for _, op in self.db.execute("select seq, op from ops where flushed = 0 order by seq").fetchall()]
        last = max([after, *(seq for seq, _, _ in stored_ops)])

        for table in ("nodes", "edges", "nodes_fts", "ops"):
            self.db.execute(f"delete from {table}")
        if self._has_vecs:
            self.db.execute("delete from vecs")
        if state:
            self._import(state)
        for seq, body in opened:
            for line in body.decode("utf-8", "replace").splitlines():
                try:
                    op = json.loads(line) if line.strip() else None
                except json.JSONDecodeError:
                    self.log(f"memory: a broken op in ops/{seq}.jsonl was skipped")
                    continue
                if isinstance(op, dict):
                    self._apply(op)
        #-- this computer's own writes so far, after everything stored and numbered after it
        self.db.execute("delete from sqlite_sequence where name = 'ops'")
        self.db.execute("insert into sqlite_sequence (name, seq) values ('ops', ?)", (last,))
        for op in local:
            self._record({key: value for key, value in op.items() if key != "seq"})
        self._set_meta("restored", "1")
        if manifest.get("snapshot"):
            self._set_meta("snapshot_key", manifest["snapshot"])
            self._set_meta("snapshot_seq", after)
            self._set_meta("snapshot_version", int(manifest.get("version") or 0))
        self._set_meta("bytes", int(manifest.get("bytes") or 0) if manifest.get("snapshot") else sum(size for _, _, size in stored_ops))
        self.db.commit()
        return self.count()

    def clear_entries(self) -> None:
        """Every entry and relation gone (a layer's copy, before it starts again from a snapshot); not committed."""
        for table in ("nodes", "edges", "nodes_fts"):
            self.db.execute(f"delete from {table}")
        if self._has_vecs:
            self.db.execute("delete from vecs")

    def export(self, version: int, ops_after: int, vectors: bool = True) -> dict:
        nodes = [
            {
                "id": node.id, "type": node.type, "title": node.title, "summary": node.summary, "attrs": node.attrs, "refs": node.refs,
                "confidence": round(node.confidence, 3), "source": node.source, "scope": node.scope, "status": node.status, "uses": node.uses,
                **({"projectId": node.project_id} if node.project_id else {}), **({"heldBy": node.held_by} if node.held_by else {}),
                "createdAt": created, "updatedAt": node.updated_at, **({"lastUsed": node.last_used} if node.last_used else {}),
            }
            for created, *row in self.db.execute(f"select created_at, {NODE_COLUMNS} from nodes order by n").fetchall()
            for node in [_node(tuple(row))]
        ]
        edges = [
            {"src": src, "rel": rel, "dst": dst, "confidence": round(confidence, 3), "source": source, "at": at}
            for src, rel, dst, confidence, source, at in self.db.execute("select src, rel, dst, confidence, source, at from edges order by src, rel, dst").fetchall()
        ]
        out: dict = {"format": SNAPSHOT_FORMAT, "version": version, "opsAfter": ops_after, "at": now_ms(), "embedModel": self.embed_model, "embedDim": self.embed_dim, "nodes": nodes, "edges": edges}
        if vectors and self._has_vecs:
            items = {node_id: _int8(_unpack(blob)) for node_id, blob in self.db.execute("select n.id, v.embedding from vecs v join nodes n on n.n = v.rowid").fetchall()}
            if items:
                out["vectors"] = {"encoding": "int8", "items": items}
        return out

    def _import(self, state: dict) -> None:
        same_model = state.get("embedModel") == self.embed_model and int(state.get("embedDim") or 0) == self.embed_dim and self._has_vecs
        vectors = ((state.get("vectors") or {}).get("items") or {}) if same_model else {}
        for item in state.get("nodes") or []:
            if item.get("type") not in NODE_TYPES or not item.get("id"):
                continue
            n = self.db.execute(
                "insert or replace into nodes (id, type, title, summary, attrs, refs, confidence, source, scope, status, created_at, updated_at, uses, last_used, project_id, held_by) "
                "values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    item["id"], item["type"], item.get("title") or item["id"], item.get("summary") or "", json.dumps(item.get("attrs") or {}, ensure_ascii=False),
                    json.dumps(item.get("refs") or [], ensure_ascii=False), float(item.get("confidence", 0.7)), item.get("source") or "", item.get("scope") or "agent",
                    item.get("status") or "active", item.get("createdAt"), item.get("updatedAt"), int(item.get("uses") or 0), item.get("lastUsed"),
                    str(item.get("projectId") or ""), str(item.get("heldBy") or ""),
                ),
            ).lastrowid
            self._index(n)
            if item["id"] in vectors:
                self.db.execute("insert into vecs (rowid, embedding) values (?, ?)", (n, _pack(_from_int8(vectors[item["id"]]))))
                self.db.execute("update nodes set embedded = 1 where n = ?", (n,))
        for edge in state.get("edges") or []:
            self._apply({"op": "add_edge", **edge})

    def snapshot(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str) -> str | None:
        """§7.3 step 7: everything flushed, then `snapshots/v<n+1>.json` sealed (signed by the agent key, for the agent
        and the company key) and the manifest pointed at it; the local op log up to it is dropped."""
        if not self.restored:
            return None
        self.flush(platform, keys, tenant_id, agent_id)
        last_seq = self.last_seq()
        current = platform.call("GET", "/agent-runtime/memory/manifest") or {}
        version = max(int((current.get("manifest") or {}).get("version") or 0), int(self.meta("snapshot_version", "0") or 0)) + 1
        key = f"snapshots/v{version}.json"
        body = json.dumps(self.export(version, last_seq), ensure_ascii=False).encode()
        if len(body) > SNAPSHOT_BYTES_MAX:
            body = json.dumps(self.export(version, last_seq, vectors=False), ensure_ascii=False).encode()
        if len(body) > SNAPSHOT_BYTES_MAX:
            self.log(f"memory snapshot skipped: {len(body)} bytes is more than one sealed object takes")
            return None
        size = self._seal_upload(platform, keys, tenant_id, agent_id, key, body)
        self._set_meta("snapshot_key", key)
        self._set_meta("snapshot_seq", last_seq)
        self._set_meta("snapshot_version", version)
        self._set_meta("bytes", size)
        self.db.commit()
        self._manifest(platform)
        self.db.execute("delete from ops where flushed = 1 and seq <= ?", (last_seq,))
        self.db.commit()
        return key

    def write_document(self, platform: Platform, keys: KeySocket, tenant_id: str, agent_id: str, title: str, markdown: str) -> str:
        """A knowledge document (§8): sealed to the company key, in the agent's knowledge folder, pointed to from memory."""
        key = f"knowledge/{slug(title)}.md"
        self._seal_upload(platform, keys, tenant_id, agent_id, key, markdown.encode())
        self.upsert("document", title, f"Knowledge document {key}", 0.9, "extraction", [key])
        return key

    #-- compaction (§7.3) ---------------------------------------------------------------------------------------------

    def compaction_due(self) -> bool:
        if not self.restored:
            return False
        if self.ops_since_snapshot() >= COMPACT_EVERY_OPS:
            return True
        last = int(self.meta("compacted_at", "0") or 0)
        return self.ops_since_snapshot() > 0 and now_ms() - last >= COMPACT_EVERY_MS

    def compact(self, judge: Callable[[str, str], dict] | None = None) -> dict:
        """Merges duplicates, closes superseded claims, raises conflicts, re-summarises, fades and promotes. `judge` is the
        cheap model (system, prompt) → JSON; without it only the steps that need no model run. Every change is an op."""
        stats = {"merged": 0, "superseded": 0, "conflicts": 0, "summarised": 0, "faded": 0, "promoted": 0, "proposed": 0}
        self.embed_pending(limit=2000)
        stats["merged"] = self._merge_duplicates(judge) if judge else 0
        stats["superseded"], stats["conflicts"] = self._supersede()
        stats["summarised"] = self._resummarise(judge) if judge else 0
        stats["faded"] = self._fade()
        stats["promoted"] = self._promote(judge) if judge else 0
        stats["proposed"] = self._reflect(judge) if judge else 0
        self.db.execute("delete from digests where at < ?", (now_ms() - DIGEST_DAYS * 86400_000,))
        self._set_meta("compacted_at", now_ms())
        self.db.commit()
        return stats

    def _active(self, where: str = "1", params: tuple = ()) -> list[tuple[int, Node]]:
        rows = self.db.execute(f"select n, {NODE_COLUMNS} from nodes where status = 'active' and ({where})", params).fetchall()
        return [(row[0], _node(row[1:])) for row in rows]

    def merge(self, keep: str, drop: str, reason: str = "duplicate") -> None:
        """Two nodes for one thing: the kept one takes the other's attributes and refs, the other is retired into it. Its
        wording waits in the kept one's notes for the next re-summary, so nothing it said is lost."""
        kept, dropped = self.get(keep), self.get(drop)
        if not kept or not dropped or keep == drop:
            return
        self.upsert(kept.type, kept.title, kept.summary, max(kept.confidence, dropped.confidence), kept.source, dropped.refs, {**dropped.attrs, **kept.attrs})
        if dropped.summary and dropped.summary != kept.summary:
            notes = json.loads(self.db.execute("select notes from nodes where id = ?", (keep,)).fetchone()[0] or "[]")
            self.db.execute("update nodes set notes = ? where id = ?", (json.dumps((notes + [f"{dropped.title}: {dropped.summary}"])[-NOTES_KEPT:], ensure_ascii=False), keep))
        self.retire(drop, reason, into=keep)

    def _merge_duplicates(self, judge: Callable[[str, str], dict]) -> int:
        if not self._has_vecs:
            return 0
        pairs: list[tuple[Node, Node]] = []
        seen: set[tuple[str, str]] = set()
        for n, node in self._active():
            vector = self._vector_of(n)
            if not vector:
                continue
            for other_n, distance in self.db.execute("select rowid, distance from vecs where embedding match ? and k = 5", (_pack(vector),)).fetchall():
                if other_n == n or 1 - distance * distance / 2 < DUPLICATE_SIMILARITY:
                    continue
                other = self.db.execute(f"select {NODE_COLUMNS} from nodes where n = ?", (other_n,)).fetchone()
                other_node = _node(other) if other else None
                key = tuple(sorted((node.id, other_node.id))) if other_node else None
                if other_node and other_node.type == node.type and other_node.type not in NEVER_MERGED and other_node.status == "active" and key not in seen:
                    seen.add(key)
                    pairs.append((node, other_node))
            if len(pairs) >= 40:
                break
        if not pairs:
            return 0
        listing = "\n".join(f"{index}. [{a.type}] \"{a.title}\": {a.summary[:200]}  ||  \"{b.title}\": {b.summary[:200]}" for index, (a, b) in enumerate(pairs))
        try:
            answer = judge(
                "You keep an AI teammate's memory tidy. You decide whether two memory entries are the same thing said twice.",
                f"Pairs:\n{listing}\n\nWhich pairs are the same real thing (same person, system, decision, preference...)? Different things that look alike are not, "
                "and neither are different events about the same work (a hand-in and its review, a plan and its escalation). "
                'Answer {"same": [pair numbers]}',
            )
        except Exception as error:  # noqa: BLE001 - compaction goes on without this step
            self.log(f"memory duplicates not checked: {error}")
            return 0
        merged = 0
        for index in answer.get("same") or []:
            if isinstance(index, int) and 0 <= index < len(pairs):
                a, b = pairs[index]
                if (self.get(a.id) or a).status != "active" or (self.get(b.id) or b).status != "active":
                    continue
                keep, drop = (a, b) if (a.uses, a.confidence, -(a.updated_at or 0)) >= (b.uses, b.confidence, -(b.updated_at or 0)) else (b, a)
                self.merge(keep.id, drop.id)
                merged += 1
        return merged

    def _supersede(self) -> tuple[int, int]:
        closed = conflicts = 0
        for src, dst, at in self.db.execute(
            "select e.src, e.dst, e.at from edges e join nodes a on a.id = e.src join nodes b on b.id = e.dst "
            "where e.rel = 'supersedes' and a.status = 'active' and b.status = 'active'"
        ).fetchall():
            old, new = self.get(dst), self.get(src)
            #-- the owner's rules are replaced only by the owner's rules, never by what the agent noted about itself
            if old and old.type in ontology.OWNER_ONLY and (not new or new.type not in ontology.OWNER_ONLY):
                continue
            if old:
                self.upsert(old.type, old.title, old.summary, old.confidence, old.source, attrs={"valid_to": time.strftime("%Y-%m-%d", time.gmtime((at or now_ms()) / 1000))}, status="superseded")
                closed += 1
        for src, dst in self.db.execute(
            "select e.src, e.dst from edges e join nodes a on a.id = e.src join nodes b on b.id = e.dst "
            "where e.rel = 'contradicts' and a.status = 'active' and b.status = 'active'"
        ).fetchall():
            a, b = self.get(src), self.get(dst)
            if not a or not b:
                continue
            pair = "|".join(sorted((src, dst)))
            if self.db.execute("select 1 from nodes where type = 'open_question' and json_extract(attrs, '$.conflict') = ?", (pair,)).fetchone():
                continue
            question = self.upsert(
                "open_question", f"Which holds: {a.title} or {b.title}?",
                f"\"{a.title}\" and \"{b.title}\" contradict each other and nothing resolves it yet. Ask the PM or whoever decided.", 0.8, "compaction",
                attrs={"conflict": pair},
            )
            if question:
                self.relate(question, "about", src, 0.9, "compaction")
                self.relate(question, "about", dst, 0.9, "compaction")
                conflicts += 1
        return closed, conflicts

    def _resummarise(self, judge: Callable[[str, str], dict]) -> int:
        rows = self.db.execute("select id, notes from nodes where status = 'active' and notes != '[]' limit 20").fetchall()
        if not rows:
            return 0
        nodes = [(self.get(node_id), json.loads(notes)) for node_id, notes in rows]
        listing = "\n".join(f"{index}. [{node.type}] {node.title}\n   now: {node.summary}\n   before: " + " | ".join(notes) for index, (node, notes) in enumerate(nodes) if node)
        try:
            answer = judge(
                "You keep an AI teammate's memory: short, current facts.",
                f"Each entry was written several times. Write one summary per entry (at most {SUMMARY_MAX} characters) that keeps what still holds, "
                f"prefers the newest where they disagree, and drops repetition.\n\n{listing}\n\n"
                'Answer {"summaries": [{"index": number, "summary": "..."}]}',
            )
        except Exception as error:  # noqa: BLE001 - compaction goes on without this step
            self.log(f"memory summaries not refreshed: {error}")
            return 0
        done = 0
        for item in answer.get("summaries") or []:
            index = item.get("index") if isinstance(item, dict) else None
            if isinstance(index, int) and 0 <= index < len(nodes) and nodes[index][0] and str(item.get("summary") or "").strip():
                node = nodes[index][0]
                self.upsert(node.type, node.title, str(item["summary"]), node.confidence, node.source)
                self.db.execute("update nodes set notes = '[]' where id = ?", (node.id,))
                done += 1
        self.db.commit()
        return done

    def _fade(self) -> int:
        faded = 0
        for _, node in self._active():
            if not node.protected(self.profile) and node.strength(self.profile) < RETIRE_BELOW:
                self.retire(node.id, "faded: not reinforced or used for a long time")
                faded += 1
        return faded

    def _promote(self, judge: Callable[[str, str], dict]) -> int:
        """Three or more lessons about the same thing become one procedure (the lessons go into it)."""
        groups: dict[str, list[Node]] = {}
        for src, dst in self.db.execute(
            "select e.src, e.dst from edges e join nodes a on a.id = e.src where e.rel = 'about' and a.type = 'lesson' and a.status = 'active'"
        ).fetchall():
            node = self.get(src)
            if node:
                groups.setdefault(dst, []).append(node)
        promoted = 0
        for target, lessons in groups.items():
            if len(lessons) < 3:
                continue
            about = self.get(target)
            listing = "\n".join(f"- {lesson.title}: {lesson.summary}" for lesson in lessons[:12])
            try:
                answer = judge(
                    "You turn an AI teammate's repeated lessons into a procedure it can follow.",
                    f"Lessons about {about.title if about else target}:\n{listing}\n\nWrite one procedure: a short title and steps (at most {SUMMARY_MAX} characters "
                    'in total). Answer {"title": "...", "steps": "..."}',
                )
            except Exception as error:  # noqa: BLE001 - compaction goes on without this step
                self.log(f"lessons not promoted: {error}")
                continue
            if not str(answer.get("title") or "").strip() or not str(answer.get("steps") or "").strip():
                continue
            procedure = self.upsert("procedure", str(answer["title"]), str(answer["steps"]), 0.85, "compaction")
            if not procedure:
                continue
            self.relate(procedure, "about", target, 0.9, "compaction")
            for lesson in lessons:
                self.retire(lesson.id, "promoted into a procedure", into=procedure)
            promoted += 1
        return promoted

    def _reflect(self, judge: Callable[[str, str], dict]) -> int:
        """Once a week (identity plan §5.5): what the agent noted about itself, read together. A pattern seen again and
        again becomes a proposal to the owner to change its profile, as an open question; the owner decides, and the
        agent's rules (self_rule) are never changed here."""
        last = int(self.meta("reflected_at", "0") or 0)
        if now_ms() - last < REFLECT_EVERY_MS:
            return 0
        self._set_meta("reflected_at", now_ms())
        observations = [node for _, node in self._active("type = 'self_observation'")]
        if len(observations) < 3:
            return 0
        rules = [node for _, node in self._active("type = 'self_rule'")]
        listing = "\n".join(f"{index}. {node.title}: {node.summary[:200]} (confidence {node.confidence:.2f}, used {node.uses})" for index, node in enumerate(observations[:40]))
        try:
            answer = judge(
                "You help an AI teammate reflect on itself, honestly and briefly.",
                f"What it noted about itself:\n{listing}\n\nThe owner's rules for it (never propose loosening one):\n"
                + ("\n".join(f"- {rule.title}: {rule.summary[:200]}" for rule in rules) or "- (none)")
                + "\n\nWhich patterns are clear enough (three or more notes, or one very strong) to propose a lasting change to how it works or talks? "
                'At most three. Answer {"proposals": [{"title": "a short name", "change": "the change to propose, one or two sentences", "notes": [note numbers]}]}',
            )
        except Exception as error:  # noqa: BLE001 - compaction goes on without this step
            self.log(f"no reflection this week: {error}")
            return 0
        proposed = 0
        for item in (answer.get("proposals") or [])[:3]:
            if not isinstance(item, dict) or not str(item.get("title") or "").strip() or not str(item.get("change") or "").strip():
                continue
            key = slug(str(item["title"]))
            if self.db.execute("select 1 from nodes where type = 'open_question' and json_extract(attrs, '$.proposal') = ?", (key,)).fetchone():
                continue
            question = self.upsert(
                "open_question", f"Proposal to the owner: {item['title']}", str(item["change"]), 0.8, "reflection",
                attrs={"proposal": key, "for": "owner"},
            )
            if not question:
                continue
            for index in item.get("notes") or []:
                if isinstance(index, int) and 0 <= index < len(observations):
                    self.relate(question, "about", observations[index].id, 0.9, "reflection")
            proposed += 1
        return proposed
