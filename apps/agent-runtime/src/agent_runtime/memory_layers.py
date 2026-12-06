"""Shared memory layers on this computer (docs/shared-memory-plan.md).

Beside the agent's own memory, it reads the company's layer and the layers of the projects it reads. Each is a
read-only copy here (`layers/<name>.db`, the same store as memory.db): its ops are fetched from the company's default
storage, up to the number the platform gave the last one, and applied in that order, so every reader holds the same.
A `MEMORY` signal on the wake socket says a layer has new ops; the config poll (15 minutes) is the fallback.

A layer's writers (the company's: the secretary; a project's: its PM and the secretary) write on their copy, and send
what they wrote as one batch: the platform numbers it and wakes the readers. A batch is encrypted here with the layer's
key (AES-256-GCM); the key is sealed for the layer's readers by its first writer, and the owner's console seals it for
readers who join later (key sync). The platform never reads a layer.

The agent that keeps a layer's snapshots (the company's: the first secretary; a project's: its PM, else the secretary)
writes one every SNAPSHOT_EVERY ops, so a new reader doesn't replay them all.
"""

from __future__ import annotations

import base64
import json
import os
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .fleet import KeySocket, KeySocketError
from .memory import ANY_PROJECT, GENERAL, Memory, Reach
from .platform import Platform, PlatformError

COMPANY = "company"
FORMAT = 1
SNAPSHOT_EVERY = 500
#-- ops in one batch (one encrypted object): the platform takes about 1 MB
BATCH_OPS = 400
#-- links asked for at once
URLS_AT_ONCE = 50
#-- one commit (a knowledge item's whole result) is one batch: the platform takes about 4 MB of it encrypted
COMMIT_MAX = 2_800_000


def layer_name(project_id: str | None) -> str:
    """`company`, or `project:<id>`: what a shared entry is qualified with (`project:<id>/<entry id>`)."""
    return f"project:{project_id}" if project_id else COMPANY


def layer_project(name: str) -> str:
    return name.split(":", 1)[1] if name.startswith("project:") else ""


def layer_context(tenant_id: str, project_id: str | None) -> str:
    """Bound into the layer's key and every object encrypted with it (mirrors contentContext.memoryLayer)."""
    return f"{tenant_id}/memory/project/{project_id}" if project_id else f"{tenant_id}/memory/company"


def encrypt(key: bytes, context: str, data: bytes) -> str:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    nonce = os.urandom(12)
    body = AESGCM(key).encrypt(nonce, data, context.encode())
    return json.dumps({"v": FORMAT, "nonce": base64.b64encode(nonce).decode(), "body": base64.b64encode(body).decode()})


def decrypt(key: bytes, context: str, text: str | bytes) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    sealed = json.loads(text)
    return AESGCM(key).decrypt(base64.b64decode(sealed["nonce"]), base64.b64decode(sealed["body"]), context.encode())


class LayerUnavailable(Exception):
    """The layer can't be written now: this agent doesn't write it, or its key or the company's storage isn't ready."""


@dataclass
class Layer:
    project_id: str
    store: Memory
    writes: bool = False
    compacts: bool = False
    readers: tuple[str, ...] = ()
    key: bytes | None = None
    snapshot_version: int = 0

    @property
    def name(self) -> str:
        return layer_name(self.project_id)

    @property
    def seq(self) -> int:
        return int(self.store.meta("layer_seq", "0") or 0)


class Layers:
    def __init__(self, state_dir: str, platform: Platform, keys: KeySocket, log: Callable[[str], None]) -> None:
        self.dir = os.path.join(state_dir, "layers")
        os.makedirs(self.dir, exist_ok=True)
        self.platform, self.keys, self.log = platform, keys, log
        self.layers: dict[str, Layer] = {}
        self.lock = threading.RLock()
        self.ready = False
        self.tenant_id = ""
        #-- the agent's embedding model and role profile, given to every layer's copy (memory.configure)
        self.embedding: tuple[Any, str, int] = (None, "none", 0)
        self.profile = None
        for file in sorted(os.listdir(self.dir)):
            if file.endswith(".db"):
                name = file[:-3].replace("project-", "project:", 1)
                self._open(layer_project(name))

    # -- the copies on this computer -----------------------------------------------------------------------------------

    def _path(self, project_id: str) -> str:
        return os.path.join(self.dir, f"project-{project_id}.db" if project_id else f"{COMPANY}.db")

    def _open(self, project_id: str) -> Layer:
        name = layer_name(project_id)
        layer = self.layers.get(name)
        if layer is None:
            store = Memory(self._path(project_id), self.log)
            store.layer = name
            self._configure(store)
            layer = self.layers[name] = Layer(project_id, store)
        return layer

    def _configure(self, store: Memory) -> None:
        embedder, model, dim = self.embedding
        store.configure(embedder, model, dim)
        if self.profile is not None:
            store.profile = self.profile

    def configure(self, embedder: Any, model: str, dim: int, profile: Any = None) -> None:
        self.embedding = (embedder, model, dim)
        self.profile = profile
        for layer in list(self.layers.values()):
            self._configure(layer.store)

    def store(self, name: str) -> Memory | None:
        layer = self.layers.get(name)
        return layer.store if layer else None

    def stores(self, project: str | Reach | None = ANY_PROJECT) -> list[tuple[str, Memory]]:
        """The layers a recall reaches (the same rule as memory.reaches): the company's always; a project's for that
        project's recall, for an app's projects, and for company-wide work (ANY_PROJECT); none for the general recall."""
        out = []
        for name, layer in list(self.layers.items()):
            if layer.key is None and not layer.seq:
                continue
            if not layer.project_id:
                out.append((name, layer.store))
            elif project is ANY_PROJECT or (isinstance(project, Reach) and layer.project_id in project.projects) or (isinstance(project, str) and project != GENERAL and project == layer.project_id):
                out.append((name, layer.store))
        #-- the more specific first: a project's layer before the company's
        return sorted(out, key=lambda item: item[0] == COMPANY)

    def writable(self) -> list[str]:
        """The layers this agent writes now (names)."""
        return [name for name, layer in self.layers.items() if layer.writes and layer.key]

    def writes(self, project_id: str | None) -> bool:
        layer = self.layers.get(layer_name(project_id))
        return bool(layer and layer.writes and layer.key)

    # -- sync: Fetch ops up to seq → apply in seq order --------------------------------------------------------------------

    def sync(self, tenant_id: str, team_keys: Callable[[list[str]], list[dict]], writers: list[dict]) -> int:
        """The layers this agent reads, each brought up to the platform's number; its own pending batches sent first. A
        layer it no longer reads is dropped from this computer. Returns the ops applied."""
        with self.lock:
            self.tenant_id = tenant_id
            listed = self.platform.call("GET", "/agent-runtime/memory-layers") or {}
            self.ready = bool(listed.get("ready"))
            seen, applied = set(), 0
            for info in listed.get("layers") or []:
                project_id = str(info.get("projectId") or "")
                layer = self._open(project_id)
                seen.add(layer.name)
                layer.writes, layer.compacts = bool(info.get("writes")), bool(info.get("compacts"))
                layer.readers = tuple(str(reader) for reader in info.get("readers") or [])
                layer.snapshot_version = int(info.get("snapshotVersion") or 0)
                if not self.ready:
                    continue
                try:
                    self._key(layer, info.get("key"), team_keys, writers)
                    if layer.key is None:
                        continue
                    if layer.writes:
                        self._flush(layer)
                    applied += self._catch_up(layer, int(info.get("seq") or 0), int(info.get("snapshotVersion") or 0), int(info.get("snapshotSeq") or 0))
                    if layer.compacts and layer.seq - int(info.get("snapshotSeq") or 0) >= SNAPSHOT_EVERY:
                        self._snapshot(layer)
                except (PlatformError, KeySocketError, OSError, ValueError) as error:
                    self.log(f"memory layer {layer.name} not synced: {error}")
            for name in [name for name in self.layers if name not in seen]:
                self._drop(name)
            return applied

    def _drop(self, name: str) -> None:
        layer = self.layers.pop(name)
        layer.store.db.close()
        for suffix in ("", "-wal", "-shm"):
            try:
                os.remove(self._path(layer.project_id) + suffix)
            except OSError:
                pass
        self.log(f"memory layer {name}: no longer read here")

    def _key(self, layer: Layer, envelope: dict | None, team_keys: Callable[[list[str]], list[dict]], writers: list[dict]) -> None:
        """The layer's key, opened with this agent's key. None yet: its first writer makes one, sealed for the readers."""
        context = layer_context(self.tenant_id, layer.project_id)
        if not envelope and layer.writes:
            made = self.keys.seal(os.urandom(32), context, team_keys(list(layer.readers)))
            stored = self.platform.call("PUT", "/agent-runtime/memory-layers/key", {**({"projectId": layer.project_id} if layer.project_id else {}), "key": made})
            envelope = (stored or {}).get("key") or made
        if not envelope:
            layer.key = None
            return
        try:
            layer.key = self.keys.open(envelope, context, writers)
        except KeySocketError as error:
            if layer.key is None:
                self.log(f"memory layer {layer.name} isn't readable with this agent's key yet ({error}); the owner's console adds it")
            layer.key = None

    def _objects(self, layer: Layer, keys: list[str]) -> dict[str, bytes]:
        found: dict[str, bytes] = {}
        for start in range(0, len(keys), URLS_AT_ONCE):
            chunk = keys[start : start + URLS_AT_ONCE]
            signed = self.platform.call("POST", "/agent-runtime/memory-layers/download-urls", {**({"projectId": layer.project_id} if layer.project_id else {}), "keys": chunk})
            for item in signed.get("urls") or []:
                found[item["key"]] = self.platform.get_bytes(item["url"])
        return found

    def _apply_batch(self, layer: Layer, name: str, body: bytes) -> int:
        count = 0
        for line in body.decode("utf-8", "replace").splitlines():
            try:
                op = json.loads(line) if line.strip() else None
            except json.JSONDecodeError:
                self.log(f"memory layer {layer.name}: a broken op in {name} was skipped")
                continue
            if isinstance(op, dict):
                layer.store._apply(op)
                count += 1
        return count

    def _catch_up(self, layer: Layer, seq: int, snapshot_version: int, snapshot_seq: int) -> int:
        """Ops after the copy's number, up to the platform's, in order. A copy behind the snapshot starts from it."""
        context = layer_context(self.tenant_id, layer.project_id)
        store = layer.store
        if seq <= layer.seq:
            return 0
        if snapshot_version and snapshot_seq > layer.seq:
            key = f"snapshots/v{snapshot_version}.json"
            state = json.loads(decrypt(layer.key or b"", f"{context}/{key}", self._objects(layer, [key])[key]))
            with store.lock:
                store.clear_entries()
                store._import(state)
                store.set_meta("layer_seq", snapshot_seq)
                store.db.commit()
        applied = 0
        wanted = [f"ops/{number}.jsonl" for number in range(layer.seq + 1, seq + 1)]
        for start in range(0, len(wanted), URLS_AT_ONCE):
            chunk = wanted[start : start + URLS_AT_ONCE]
            objects = self._objects(layer, chunk)
            with store.lock:
                for key in chunk:
                    try:
                        body = decrypt(layer.key or b"", context, objects[key])
                    except (KeyError, ValueError) as error:
                        #-- not opened with this key (two writers made keys at once, or it was damaged): skipped, not retried
                        self.log(f"memory layer {layer.name}: {key} doesn't open ({type(error).__name__}); skipped")
                        body = b""
                    applied += self._apply_batch(layer, key, body)
                    store.set_meta("layer_seq", int(key[4:-6]))
                store.db.commit()
        if applied:
            self.log(f"memory layer {layer.name}: {applied} ops applied, up to {layer.seq}")
        return applied

    # -- writing: on this copy, then one batch to the platform -------------------------------------------------------------

    def write(self, project_id: str | None, write: Callable[[Memory], Any]) -> Any:
        """Writes on the layer's copy (`write` gets its store: upsert, relate, retire), then sends what it wrote as one
        batch. Raises LayerUnavailable when this agent can't write the layer now. A batch the platform didn't take stays
        on the copy and goes with the next sync."""
        with self.lock:
            layer = self.layers.get(layer_name(project_id))
            if layer is None or not layer.writes or layer.key is None or not self.ready:
                raise LayerUnavailable(f"{layer_name(project_id)} isn't writable by this agent now")
            #-- what other writers added first, so this writes on the latest
            try:
                self._refresh(layer)
            except (PlatformError, OSError, ValueError) as error:
                self.log(f"memory layer {layer.name} not brought up to date before writing: {error}")
            result = write(layer.store)
            try:
                self._flush(layer)
            except (PlatformError, OSError) as error:
                self.log(f"memory layer {layer.name}: the batch waits for the next sync ({error})")
            return result

    def _refresh(self, layer: Layer) -> None:
        listed = self.platform.call("GET", "/agent-runtime/memory-layers") or {}
        info = next((item for item in listed.get("layers") or [] if str(item.get("projectId") or "") == layer.project_id), None)
        if info:
            self._catch_up(layer, int(info.get("seq") or 0), int(info.get("snapshotVersion") or 0), int(info.get("snapshotSeq") or 0))

    def _flush(self, layer: Layer) -> int:
        """The copy's unsent ops, as batches. The platform gives each its number; if other writers' batches came between,
        they are applied first and this one again after them, so this copy ends in the platform's order like every other."""
        store, context, sent = layer.store, layer_context(self.tenant_id, layer.project_id), 0
        while True:
            with store.lock:
                rows = store.db.execute("select seq, op from ops where flushed = 0 order by seq limit ?", (BATCH_OPS,)).fetchall()
            if not rows or layer.key is None:
                return sent
            body = "\n".join(op for _, op in rows).encode()
            posted = self.platform.call("POST", "/agent-runtime/memory-layers/ops", {**({"projectId": layer.project_id} if layer.project_id else {}), "data": encrypt(layer.key, context, body)})
            self._settle(layer, rows, body, int(posted["seq"]))
            sent += len(rows)

    def _settle(self, layer: Layer, rows: list[tuple], body: bytes, seq: int) -> None:
        """A batch the platform numbered `seq`: other writers' batches that came between are applied first and this one
        again after them, so this copy ends in the platform's order like every other."""
        store, context = layer.store, layer_context(self.tenant_id, layer.project_id)
        between = [f"ops/{number}.jsonl" for number in range(layer.seq + 1, seq)]
        objects = self._objects(layer, between) if between else {}
        with store.lock:
            for key in between:
                try:
                    self._apply_batch(layer, key, decrypt(layer.key or b"", context, objects[key]))
                except (KeyError, ValueError):
                    self.log(f"memory layer {layer.name}: {key} doesn't open; skipped")
            if between:
                self._apply_batch(layer, f"ops/{seq}.jsonl", body)
            store.set_meta("layer_seq", seq)
            store.db.executemany("delete from ops where seq = ?", [(row_seq,) for row_seq, _ in rows])
            store.db.commit()
        self.log(f"memory layer {layer.name}: {len(rows)} ops written as {seq}")

    def commit(self, project_id: str | None, write: Callable[[Memory], Any], send: Callable[[str], int]) -> Any:
        """Like `write`, but all of it is one batch that `send` delivers (a knowledge item's commit: the platform adds it to
        the layer only if the claim still holds) and returns its number. If it isn't taken, nothing of it stays: the copy
        is rebuilt from the layer as it is. Raises LayerUnavailable, ValueError (too large for one batch), or what `send`
        raised."""
        with self.lock:
            layer = self.layers.get(layer_name(project_id))
            if layer is None or not layer.writes or layer.key is None or not self.ready:
                raise LayerUnavailable(f"{layer_name(project_id)} isn't writable by this agent now")
            self._refresh(layer)
            self._flush(layer)
            result = write(layer.store)
            with layer.store.lock:
                rows = layer.store.db.execute("select seq, op from ops where flushed = 0 order by seq").fetchall()
            if not rows:
                return result
            body = "\n".join(op for _, op in rows).encode()
            try:
                if len(body) > COMMIT_MAX:
                    raise ValueError(f"{len(body)} bytes is more than one batch holds")
                seq = send(encrypt(layer.key, layer_context(self.tenant_id, layer.project_id), body))
            except BaseException:
                self._rebuild(layer)
                raise
            self._settle(layer, rows, body, seq)
            return result

    def _rebuild(self, layer: Layer) -> None:
        """The copy, as the layer is: what was written here and not taken is dropped, and the copy fetched again."""
        store = layer.store
        with store.lock:
            store.db.execute("delete from ops where flushed = 0")
            store.clear_entries()
            store.set_meta("layer_seq", 0)
            store.db.commit()
        try:
            self._refresh(layer)
        except (PlatformError, OSError, ValueError) as error:
            self.log(f"memory layer {layer.name}: fetched again at the next sync ({error})")

    def read_text(self, project_id: str | None, url: str, item_id: str, version: int) -> str:
        """A knowledge item's kept text (knowledge_read), encrypted with its layer's key."""
        layer = self.layers.get(layer_name(project_id))
        if layer is None or layer.key is None:
            raise LayerUnavailable(f"{layer_name(project_id)} isn't readable here yet")
        return decrypt(layer.key, kept_text_context(self.tenant_id, project_id, item_id, version), self.platform.get_bytes(url)).decode("utf-8", "replace")

    def seal_text(self, project_id: str | None, item_id: str, version: int, text: str) -> bytes:
        layer = self.layers.get(layer_name(project_id))
        if layer is None or layer.key is None:
            raise LayerUnavailable(f"{layer_name(project_id)} has no key here yet")
        return encrypt(layer.key, kept_text_context(self.tenant_id, project_id, item_id, version), text.encode()).encode()

    def _snapshot(self, layer: Layer) -> None:
        version = layer.snapshot_version + 1
        key = f"snapshots/v{version}.json"
        seq = layer.seq
        body = json.dumps(layer.store.export(version, seq, vectors=False), ensure_ascii=False).encode()
        signed = self.platform.call("POST", "/agent-runtime/memory-layers/snapshot-url", {**({"projectId": layer.project_id} if layer.project_id else {}), "version": version})
        self.platform.put_bytes(signed["url"], encrypt(layer.key or b"", f"{layer_context(self.tenant_id, layer.project_id)}/{key}", body).encode(), "application/json")
        self.platform.call("PUT", "/agent-runtime/memory-layers/snapshot", {**({"projectId": layer.project_id} if layer.project_id else {}), "version": version, "seq": seq})
        layer.snapshot_version = version
        self.log(f"memory layer {layer.name}: snapshot v{version} up to {seq}")


def kept_text_context(tenant_id: str, project_id: str | None, item_id: str, version: int) -> str:
    return f"{layer_context(tenant_id, project_id)}/knowledge/{item_id}/v{version}"


def qualified(layer: str, node_id: str) -> str:
    """A shared entry as personal memory points at it: `company/<id>`, `project:<id>/<id>`."""
    return f"{layer}/{node_id}"


QUALIFIED = re.compile(r"^(company|project:[A-Za-z0-9_-]+)/(.+)$")


def split_qualified(ref: str) -> tuple[str, str] | None:
    matched = QUALIFIED.match(ref or "")
    return (matched.group(1), matched.group(2)) if matched else None
