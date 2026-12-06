"""The company's projects and knowledge, as this agent reads them (design/agent-runtime-plan.md §8.4).

On every config change (a project or a knowledge item changed) the runtime fetches the projects it reads (its own; the
secretary every project) and the knowledge it reads (the company's, and those projects'), opens them through the key
socket, and keeps them:
- in memory, the projects as `project` entries (source `project:<id>`), so search and the working set find them;
- in a local copy (knowledge.json on the volume), for the chat prompt and `knowledge_read`.
Knowledge items are no longer copied into the agent's own memory as `document` entries: what they say is extracted into
the company's and the projects' shared layers (docs/shared-memory-plan.md). Entries an earlier runtime wrote stay as
they are, and fade like any other.
Knowledge is written back (`knowledge_write`) sealed for its readers: the company's for every agent, a project's for
its team and the secretary. The secretary writes anywhere, a project's PM its own; the platform checks it too. An item
is direct text or one file (an attachment of the message), encrypted here with a key of its own and uploaded.

Processing (docs/shared-memory-plan.md, "Processing knowledge"): an item the platform says this agent processes now
(the company's: a secretary; a project's: its PM, else a secretary) is claimed for its version, two minutes after its
last change; opened, turned into text (knowledge_files.py), checked against the platform's limits, extracted part by
part with every type a layer holds, and committed to its layer as one batch: its earlier entries retired, a pointer entry
(its name and one line, never its text), the new entries and their relations. Its text is kept, encrypted with the
layer's key, for knowledge_read. Anything failing before the commit is reported with its reason, and nothing of it
reaches the layer.
"""

from __future__ import annotations

import base64
import json
import os
import time
from collections.abc import Callable
from typing import Any

from . import knowledge_files, ontology
from .fleet import KeySocket, KeySocketError
from .knowledge_files import Unreadable
from .llm import ModelError
from .memory import GENERAL, Memory
from .memory_layers import LayerUnavailable, Layers, layer_name
from .platform import Platform, PlatformError

#-- kinds have no behaviour (docs/shared-memory-plan.md, "Knowledge kinds"): only part of an item's sealing context, so
#-- old items open under their own; whatever is written now is REFERENCE
KIND = "REFERENCE"
NAME_MAX = 256
#-- direct text; a longer one goes in as a file
DETAIL_MAX = 50_000
#-- an item is processed this long after its last change (several quick edits: once)
QUIET_MS = 120_000
#-- a long text is extracted in parts of this many characters, every part before the one commit
PART_CHARS = 14_000
#-- the claim is renewed when it is this old
RENEW_S = 60
#-- knowledge_read returns a long text a part at a time
READ_PART = 20_000
#-- the platform's state of items not yet processed is fetched again this often (a PM's time to take an item, a retry)
QUEUE_EVERY_S = 180


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def from_b64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class ClaimLost(Exception):
    """The item changed, or another agent took it: nothing is committed or failed."""


class InvalidResult(Exception):
    """The model's answer couldn't be used."""


def goal_context(tenant_id: str, project_id: str) -> str:
    return f"{tenant_id}/project/{project_id}/goal"


def environment_context(tenant_id: str, project_id: str, name: str) -> str:
    #-- shared/common/src/project-content.ts contentContext.projectEnvironment
    return f"{tenant_id}/project/{project_id}/environment/{name}"


def environments_text(environments: list[dict]) -> str:
    """A project's environments for a prompt: where each is, and whether its PM may acceptance-test it."""
    return "; ".join(f"{item['name']} {item.get('url') or '(its URL is not readable for you yet)'} ("
                     + ("the PM may test it" if item.get("pmMayTest") else "the PM may not test it") + ")" for item in environments)


def knowledge_context(tenant_id: str, project_id: str | None, kind: str) -> str:
    return f"{tenant_id}/project/{project_id}/knowledge/{kind}" if project_id else f"{tenant_id}/company/knowledge/{kind}"


class Knowledge:
    def __init__(self, state_dir: str, memory: Memory, log: Callable[[str], None]) -> None:
        self.path = os.path.join(state_dir, "knowledge.json")
        self.memory = memory
        self.log = log
        self.projects: list[dict] = []
        self.items: list[dict] = []
        self.writes_company = False
        self.writes_projects: list[str] = []
        #-- the items the platform says this agent processes now (raw, with their processing), and the limits
        self.queue: list[dict] = []
        self.limits: dict = knowledge_files.limits_of(None)
        self.queue_at = 0.0
        #-- a task's project, by its id (for the memory upgrade; set by the runtime)
        self.task_project: Callable[[str], str | None] | None = None
        try:
            with open(self.path, encoding="utf-8") as handle:
                saved = json.load(handle)
            self.projects, self.items = saved.get("projects") or [], saved.get("items") or []
            self.writes_company, self.writes_projects = bool(saved.get("writesCompany")), saved.get("writesProjects") or []
        except (OSError, ValueError):
            pass

    # -- reading -------------------------------------------------------------------------------------------------------

    def project_named(self, name: str) -> dict | None:
        wanted = name.strip().lower()
        return next((project for project in self.projects if project["name"].lower() == wanted or project["id"] == name.strip()), None)

    def find(self, name_or_id: str) -> dict | None:
        wanted = name_or_id.strip().lower()
        return next((item for item in self.items if item["id"] == name_or_id.strip() or item["name"].lower() == wanted), None)

    def project_name(self, project_id: str | None) -> str:
        return next((project["name"] for project in self.projects if project["id"] == project_id), "the company") if project_id else "the company"

    def describe(self, limit: int = 20, only: str | None = None, among: list[str] | None = None) -> str:
        """For a prompt: the projects this agent reads (goal, team, connectors) and the knowledge there is, by name.
        `only`: a project's id (that project only), "" (the projects by name only), None (all of them). `among`: only
        these projects exist for this conversation (one of the agent's own apps covers them)."""
        if only == "":
            names = ", ".join(item["name"] for item in self.projects[:limit] if among is None or item["id"] in among)
            company = ", ".join(item["name"] for item in self.items if not item.get("projectId"))
            return (f"Your projects: {names or 'none yet'}." + (f"\nThe company's knowledge (knowledge_read in a work run): {company}" if company else ""))
        lines = []
        for project in [item for item in self.projects if only is None or item["id"] == only][:limit]:
            team = ", ".join(project.get("team") or []) or "no team yet"
            connectors = ", ".join(project.get("connectors") or [])
            lines.append(
                f"- {project['name']} ({project.get('status', '').lower() or 'active'}): {(project.get('goal') or 'no goal written yet')[:200]}. Team: {team}."
                + (f" Connectors: {connectors}." if connectors else "")
                + (f" Features (task tags): {', '.join(project['features'])}." if project.get("features") else "")
                + (f" Environments: {environments_text(project['environments'])}." if project.get("environments") else "")
            )
        knowledge = {}
        for item in [entry for entry in self.items if only is None or not entry.get("projectId") or entry["projectId"] == only]:
            knowledge.setdefault(self.project_name(item.get("projectId")), []).append(item["name"])
        text = ("Projects:\n" + "\n".join(lines)) if lines else "Projects: none yet."
        if knowledge:
            text += "\nKnowledge (read it in full with knowledge_read in a work run):\n" + "\n".join(f"- {where}: {', '.join(names[:12])}" for where, names in knowledge.items())
        return text

    # -- sync ----------------------------------------------------------------------------------------------------------

    def sync(self, platform: Platform, keys: KeySocket, tenant_id: str, writers: list[dict]) -> None:
        projects = platform.call("GET", "/agent-runtime/projects").get("projects") or []
        found = platform.call("GET", "/agent-runtime/knowledge") or {}
        self._take_queue(found)
        opened_projects = []
        for project in projects:
            goal = None
            if project.get("goal"):
                try:
                    goal = str(keys.open_json(project["goal"], goal_context(tenant_id, project["id"]), writers))
                except KeySocketError as error:
                    self.log(f"the goal of {project.get('name')} isn't readable yet ({error})")
            environments = []
            for environment in project.get("environments") or []:
                if not isinstance(environment, dict) or not environment.get("name"):
                    continue
                url = None
                if environment.get("url"):
                    try:
                        #-- sealed as a plain JSON string, like the goal
                        url = str(keys.open_json(environment["url"], environment_context(tenant_id, project["id"], str(environment["name"])), writers))
                    except KeySocketError as error:
                        self.log(f"the {environment['name']} URL of {project.get('name')} isn't readable yet ({error})")
                environments.append({"name": str(environment["name"]), "url": url, "pmMayTest": bool(environment.get("pmMayTest"))})
            opened_projects.append({
                "id": project["id"], "name": project.get("name") or project["id"], "status": project.get("status") or "", "goal": goal,
                "pm": (project.get("pm") or {}).get("name"),
                "team": [f"{member['name']} ({str(member.get('role', '')).lower().replace('_', ' ')})" for member in project.get("members") or []],
                "connectors": [connector.get("name") or connector.get("kind") for connector in project.get("connectors") or []],
                "features": list(project.get("tags") or []),
                "environments": environments,
            })
        opened_items = []
        for item in found.get("items") or []:
            processing = item.get("processing") or {}
            if processing.get("state") == "REMOVING":
                continue
            try:
                content = keys.open_json(item["content"], knowledge_context(tenant_id, item.get("projectId"), item["kind"]), writers)
            except KeySocketError as error:
                self.log(f"a knowledge item isn't readable yet ({error})")
                continue
            if not isinstance(content, dict) or not str(content.get("name") or "").strip():
                continue
            file = content.get("file") if isinstance(content.get("file"), dict) else None
            opened_items.append({
                "id": item["id"], "projectId": item.get("projectId"), "kind": item["kind"], "name": str(content["name"])[:NAME_MAX],
                "detail": str(content.get("detail") or "")[:DETAIL_MAX], "addedBy": item.get("addedBy"), "updatedAt": item.get("updatedAt"),
                **({"file": str(file.get("name") or "")} if file else {}),
                "processedVersion": processing.get("processedVersion"), "state": processing.get("state"),
            })
        self.projects, self.items = opened_projects, opened_items
        self.writes_company, self.writes_projects = bool(found.get("writesCompany")), list(found.get("writesProjects") or [])
        self._remember()
        self._save()
        self.log(f"knowledge: {len(self.projects)} projects, {len(self.items)} items")

    def _take_queue(self, found: dict) -> None:
        self.queue = [item for item in found.get("items") or [] if item.get("process")]
        self.limits = knowledge_files.limits_of(found.get("limits"))
        self.queue_at = time.time()

    def refresh_queue(self, platform: Platform) -> None:
        """Only what to process now (no item opened): a PM's time to take an item ran out, a failure is due again."""
        self._take_queue(platform.call("GET", "/agent-runtime/knowledge") or {})

    def queue_due(self) -> bool:
        return time.time() - self.queue_at >= QUEUE_EVERY_S and any(item.get("state") in ("PENDING", "WAITING", "FAILED", None) for item in self.items)

    def _save(self) -> None:
        with open(self.path, "w", encoding="utf-8") as handle:
            json.dump({"projects": self.projects, "items": self.items, "writesCompany": self.writes_company, "writesProjects": self.writes_projects}, handle)

    def upgrade_memory(self) -> int:
        """Once per computer (design/multi-project-plan.md §5): entries from before projects were kept apart get theirs, from
        their project tag (a name), their source (a task, a project, a knowledge item) or what they belong to. What can't be
        tied to a project stays general. Same-titled entries already merged into one stay as one, in one project."""
        memory = self.memory
        if memory.meta("project_ids") == "1":
            return 0
        by_name = {str(project["name"]).lower(): project["id"] for project in self.projects}
        of_item = {item["id"]: item.get("projectId") for item in self.items}
        tasks: dict[str, str | None] = {}

        def task_project(task_id: str) -> str | None:
            if task_id not in tasks and self.task_project and len(tasks) < 300:
                tasks[task_id] = self.task_project(task_id)
            return tasks.get(task_id)
        tagged = 0
        for (node_id,) in memory.db.execute("select id from nodes where project_id = '' and scope != 'company'").fetchall():
            node = memory.get(node_id)
            if not node:
                continue
            project_id = by_name.get(str(node.attrs.get("project") or "").lower())
            for ref in node.refs:
                if project_id:
                    break
                kind, _, value = ref.partition(":")
                project_id = {"project": value if kind == "project" else None, "knowledge": of_item.get(value), "task": task_project(value) if kind == "task" else None}.get(kind)
            if project_id:
                memory._record({"op": "upsert_node", "id": node.id, "type": node.type, "project_id": project_id, "scope": "project"})
                tagged += 1
        memory.db.commit()
        memory.set_meta("project_ids", "1")
        self.log(f"memory: {tagged} entries tied to their projects")
        return tagged

    def _remember(self) -> None:
        """Projects as memory entries (the platform is their source: they are reinforced, never faded)."""
        for project in self.projects:
            attrs = {key: value for key, value in {"pm": project.get("pm"), "team": ", ".join(project.get("team") or []), "connectors": ", ".join(project.get("connectors") or []), "features": ", ".join(project.get("features") or []), "status": project.get("status")}.items() if value}
            self.memory.upsert("project", project["name"], project.get("goal") or "", 0.95, "platform", [f"project:{project['id']}"], attrs=attrs, scope="project", project_id=project["id"])

    # -- processing into shared memory -----------------------------------------------------------------------------------

    def next_due(self) -> dict | None:
        """The item to process now: the platform says this agent processes it, and it hasn't changed for QUIET_MS."""
        now = time.time() * 1000
        return next((item for item in self.queue if (item.get("processing") or {}).get("state") == "REMOVING" or now - int(item.get("updatedAt") or 0) >= QUIET_MS), None)

    def process_next(self, platform: Platform, keys: KeySocket, layers: Layers, ask: Callable[[str, str, int], dict], agent_name: str, role: str,
                     tenant_id: str, writers: list[dict]) -> str | None:
        """Claims, processes and commits (or fails) the next due item. Returns its id, or None when nothing was due."""
        item = self.next_due()
        if item is None:
            return None
        self.queue.remove(item)
        processing = item.get("processing") or {}
        item_id, version, project_id = item["id"], int(processing.get("version") or 1), item.get("projectId") or None
        try:
            claim = platform.call("POST", f"/agent-runtime/knowledge/{item_id}/claim", {"version": version})
        except PlatformError as error:
            self.log(f"knowledge {item_id} not claimed: {error}")
            return None
        run = _Run(self, platform, layers, item_id, version, project_id, processing)
        try:
            if processing.get("state") == "REMOVING":
                run.commit(None)
                self.log(f"knowledge {item_id}: removed from {layer_name(project_id)}'s memory")
                return item_id
            content = self._open(keys, item, tenant_id, writers)
            text = run.text(content, claim)
            found = run.extract(ask, agent_name, role, str(content.get("name") or ""), text)
            platform.put_bytes(claim["textUrl"], layers.seal_text(project_id, item_id, version, text), "application/json")
            seq = run.commit({"name": str(content.get("name") or ""), "text": text, "found": found})
            self.log(f"knowledge {item_id} v{version}: {len(found.get('nodes') or [])} entries into {layer_name(project_id)}'s memory as {seq}")
        except ClaimLost as error:
            self.log(f"knowledge {item_id}: the claim ended ({error}); nothing committed")
        except Unreadable as error:
            run.fail(error.code, error.limit)
        except KeySocketError as error:
            self.log(f"knowledge {item_id} doesn't open yet: {error}")
            run.fail("KEY_NOT_READY")
        except LayerUnavailable as error:
            self.log(f"knowledge {item_id}: {error}")
            run.fail("KEY_NOT_READY")
        except ModelError as error:
            self.log(f"knowledge {item_id}: the model didn't answer ({error})")
            run.fail("MODEL_UNAVAILABLE")
        except InvalidResult as error:
            self.log(f"knowledge {item_id}: {error}")
            run.fail("INVALID_RESULT")
        except (PlatformError, OSError) as error:
            self.log(f"knowledge {item_id}: storage ({error})")
            run.fail("STORAGE_UNAVAILABLE")
        return item_id

    def _open(self, keys: KeySocket, item: dict, tenant_id: str, writers: list[dict]) -> dict:
        content = keys.open_json(item["content"], knowledge_context(tenant_id, item.get("projectId"), item["kind"]), writers)
        if not isinstance(content, dict) or not str(content.get("name") or "").strip():
            raise Unreadable("UNREADABLE_FILE", "the item has no name")
        return content

    def kept_text(self, platform: Platform, layers: Layers, item: dict) -> str:
        """The text of a file item's version processed last (cached here once read)."""
        folder = os.path.join(os.path.dirname(self.path), "knowledge-text")
        path = os.path.join(folder, f"{item['id']}-v{item.get('processedVersion')}.txt")
        if os.path.exists(path):
            with open(path, encoding="utf-8") as handle:
                return handle.read()
        signed = platform.call("POST", f"/agent-runtime/knowledge/{item['id']}/text-url", {})
        text = layers.read_text(item.get("projectId"), signed["url"], item["id"], int(signed["version"]))
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, f"{item['id']}-v{signed['version']}.txt"), "w", encoding="utf-8") as handle:
            handle.write(text)
        return text

    # -- writing -------------------------------------------------------------------------------------------------------

    def can_write(self, project_id: str | None) -> bool:
        return project_id in self.writes_projects if project_id else self.writes_company

    def write(self, platform: Platform, seal: Callable[[Any, str, list[str]], dict], tenant_id: str, readers: list[str], scope: str, name: str, detail: str,
              file: tuple[str, str, bytes] | None = None) -> str:
        """Adds an item, or updates the one of that name where it goes. `scope` is "company" or a project's name. `file`:
        (name, media type, bytes) of an attachment, stored as the item instead of `detail`: checked against the
        platform's limits, encrypted here with a key of its own, and uploaded."""
        kind = KIND
        project = None if scope.strip().lower() in ("company", "") else self.project_named(scope)
        if scope.strip().lower() not in ("company", "") and not project:
            return f"Not written: no project named {scope}. Projects: {', '.join(p['name'] for p in self.projects) or 'none'}."
        project_id = project["id"] if project else None
        if not self.can_write(project_id):
            return "Not written: " + ("only the secretary writes company knowledge." if not project_id else f"only the secretary and {project['name']}'s PM write its knowledge.")
        content: dict[str, Any] = {"name": name.strip()[:NAME_MAX], "detail": detail.strip()[:DETAIL_MAX]}
        if not content["name"]:
            return "Not written: give it a name."
        stored = None
        if file:
            try:
                content["file"], stored = self._upload(platform, *file)
            except Unreadable as error:
                return f"Not written: {file[0]} " + {"UNSUPPORTED_TYPE": "isn't a type knowledge takes (.txt .md .csv .pdf .xlsx .docx .png .jpg).",
                                                     "TOO_LARGE": f"is over the platform's limit ({error.limit}): split it into several items.",
                                                     "PASSWORD_PROTECTED": "is password-protected: ask for it without the password."}.get(error.code, f"can't be read ({error}).")
            except PlatformError as error:
                return f"Not written: the file couldn't be uploaded ({error})."
            content.pop("detail")
        envelope = seal(content, knowledge_context(tenant_id, project_id, kind), readers)
        body = {**({"projectId": project_id} if project_id else {}), "kind": kind, "content": envelope, **({"file": stored} if stored else {})}
        existing = next((item for item in self.items if item["name"].lower() == content["name"].lower() and item.get("projectId") == project_id), None)
        saved = platform.call("PUT", f"/agent-runtime/knowledge/{existing['id']}", body) if existing else platform.call("POST", "/agent-runtime/knowledge", body)
        record = {"id": saved["id"], "projectId": project_id, "kind": kind, "name": content["name"], "detail": content.get("detail", ""), "addedBy": None, "updatedAt": None,
                  **({"file": file[0]} if file else {}), "state": "PENDING"}
        self.items = [item for item in self.items if item["id"] != saved["id"]] + [record]
        self._remember()
        self._save()
        return (f"{'Updated' if existing else 'Added'} {content['name']} in {self.project_name(project_id)}'s knowledge. It is processed into "
                f"{'the company' if not project_id else 'the project'}'s memory shortly (list_knowledge shows where it is).")

    def _upload(self, platform: Platform, name: str, media_type: str, data: bytes) -> tuple[dict, dict]:
        """An attachment as a knowledge file: checked, encrypted with a fresh key, uploaded. (sealed file, platform's file)"""
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        group = knowledge_files.check(name, data, self.limits)
        key, nonce = os.urandom(32), os.urandom(12)
        cipher = AESGCM(key).encrypt(nonce, data, None)
        upload = platform.call("POST", "/agent-runtime/knowledge/files", {"group": group, "size": len(cipher)})
        platform.put_bytes(upload["url"], cipher, "application/octet-stream")
        sealed = {"name": name[:NAME_MAX], "type": media_type, "size": len(data), "objectKey": upload["objectKey"], "key": b64url(key), "nonce": b64url(nonce)}
        return sealed, {"objectKey": upload["objectKey"], "group": group, "size": len(cipher)}


class _Run:
    """One item's processing under its claim."""

    def __init__(self, knowledge: Knowledge, platform: Platform, layers: Layers, item_id: str, version: int, project_id: str | None, processing: dict) -> None:
        self.knowledge, self.platform, self.layers = knowledge, platform, layers
        self.item_id, self.version, self.project_id, self.processing = item_id, version, project_id, processing
        self.renewed = time.time()

    def renew(self) -> None:
        if time.time() - self.renewed < RENEW_S:
            return
        try:
            self.platform.call("POST", f"/agent-runtime/knowledge/{self.item_id}/renew", {"version": self.version})
        except PlatformError as error:
            raise ClaimLost(str(error)) from error
        self.renewed = time.time()

    def fail(self, code: str, limit: str = "") -> None:
        self.knowledge.log(f"knowledge {self.item_id} v{self.version} failed: {code}{f' ({limit})' if limit else ''}")
        try:
            self.platform.call("POST", f"/agent-runtime/knowledge/{self.item_id}/fail", {"version": self.version, "failure": code, **({"limit": limit} if limit else {})})
        except PlatformError as error:
            self.knowledge.log(f"knowledge {self.item_id}: the failure wasn't reported ({error}); the claim ends on its own")

    def text(self, content: dict, claim: dict) -> str:
        """Direct text as it is; a file downloaded, opened with its own key, checked and turned into text."""
        file = content.get("file") if isinstance(content.get("file"), dict) else None
        if not file:
            text = str(content.get("detail") or "")
            if not text.strip():
                raise Unreadable("NO_TEXT")
            return text
        if not claim.get("fileUrl"):
            raise Unreadable("UNREADABLE_FILE", "no file stored")
        from cryptography.exceptions import InvalidTag
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        cipher = self.platform.get_bytes(claim["fileUrl"])
        try:
            data = AESGCM(from_b64url(str(file["key"]))).decrypt(from_b64url(str(file["nonce"])), cipher, None)
        except (InvalidTag, ValueError, KeyError) as error:
            raise Unreadable("UNREADABLE_FILE", "it doesn't open with its key") from error
        return knowledge_files.to_text(str(file.get("name") or ""), data, self.knowledge.limits)

    def extract(self, ask: Callable[[str, str, int], dict], agent_name: str, role: str, name: str, text: str) -> dict:
        """Every part extracted, with every type a layer holds, against what the layers already hold (their names reused)."""
        from .learning import extract

        where = self.knowledge.project_name(self.project_id)
        nodes: list[dict] = []
        edges: list = []
        parts = [text[start : start + PART_CHARS] for start in range(0, len(text), PART_CHARS)] or [""]
        for number, part in enumerate(parts, 1):
            self.renew()
            known = self.knowledge.memory.working_set(f"{name}\n{part[:2000]}", limit=16, project=self.project_id or GENERAL)
            header = f"Knowledge item \"{name}\"" + (f", part {number} of {len(parts)}" if len(parts) > 1 else "") + ":\n"
            found = extract(ask, agent_name, role, header + part, known, types=ontology.LAYER_TYPES, knowledge=where)
            if not isinstance(found, dict) or not isinstance(found.get("nodes", []), list) or not isinstance(found.get("edges", []), list):
                raise InvalidResult("the extraction wasn't nodes and edges")
            nodes += [node for node in found.get("nodes") or [] if isinstance(node, dict)]
            edges += found.get("edges") or []
        if not any(str(node.get("type", "")).strip().lower() in ontology.LAYER_TYPES for node in nodes):
            raise Unreadable("NOTHING_EXTRACTED")
        self.renew()
        return {"nodes": nodes, "edges": edges}

    def commit(self, result: dict | None) -> int:
        """One batch to the item's layer: its earlier entries retired, then (unless it is being removed) its pointer entry
        and what was extracted. Taken by the platform only while the claim holds."""
        ref = f"knowledge:{self.item_id}"
        moved_from = self.processing.get("processedLayer")
        if moved_from and moved_from != (self.project_id or "company"):
            #-- the item moved to another project: its entries there are retired first (a batch of its own)
            old = None if moved_from == "company" else moved_from
            try:
                self.layers.write(old, lambda store: _retire(store, ref))
            except LayerUnavailable as error:
                self.knowledge.log(f"knowledge {self.item_id}: its entries in {layer_name(old)} stay ({error})")

        def write(store: Memory) -> int:
            retired = _retire(store, ref)
            if result is None:
                return retired
            from .learning import _write_layer

            scope = "project" if self.project_id else "company"
            first_line = next((line.strip().lstrip("#").strip() for line in result["text"].splitlines() if line.strip()), "")
            pointer = store.upsert("document", result["name"], first_line[:200], 0.95, "knowledge", [ref], attrs={"knowledge": self.item_id}, scope=scope, writer="owner")
            items = []
            for node in result["found"]["nodes"]:
                if str(node.get("type", "")).strip().lower() not in ontology.LAYER_TYPES or str(node.get("sensitivity") or "").lower() == "private":
                    continue
                attrs = dict(node.get("attrs") or {}) if isinstance(node.get("attrs"), dict) else {}
                if node.get("standing") is True:
                    attrs["standing"] = "yes"
                items.append({**node, "attrs": attrs, "confidence": max(0.85, float(node.get("confidence") or 0.9) if isinstance(node.get("confidence"), (int, float)) else 0.9)})
            ids, _ = _write_layer(store, items, result["found"]["edges"], "knowledge", ref, "owner", "", "", self.project_id or "")
            for qualified in ids:
                node_id = qualified.split("/", 1)[1]
                if pointer and node_id != pointer:
                    store.relate(node_id, "documented_in", pointer, 0.9, "knowledge")
            return len(ids)

        def send(data: str) -> int:
            try:
                return int(self.platform.call("POST", f"/agent-runtime/knowledge/{self.item_id}/commit", {"version": self.version, "data": data})["seq"])
            except PlatformError as error:
                if error.status in (403, 404, 412):
                    raise ClaimLost(str(error)) from error
                raise

        try:
            return self.layers.commit(self.project_id, write, send)
        except ValueError as error:
            raise Unreadable("TOO_LARGE", str(error)) from error


def _retire(store: Memory, ref: str) -> int:
    """The entries a knowledge item's earlier version wrote, out of use (a later version names them again if they hold)."""
    found = [row[0] for row in store.db.execute("select id from nodes where status != 'retired' and refs like ?", (f'%"{ref}"%',)).fetchall()]
    for node_id in found:
        store.retire(node_id, "its knowledge item changed")
    return len(found)
