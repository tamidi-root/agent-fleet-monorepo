"""The company's projects and knowledge, as this agent reads them (design/agent-runtime-plan.md §8.4).

On every config change (a project or a knowledge item changed) the runtime fetches the projects it reads (its own; the
secretary every project) and the knowledge it reads (the company's, and those projects'), opens them through the key
socket, and keeps them:
- in memory, as `project` and `document` entries whose source is the item (`project:<id>`, `knowledge:<id>`), related
  to each other, so search and the working set find them; an item removed is retired;
- in a local copy (knowledge.json on the volume), for the chat prompt and `knowledge_read`.
Knowledge is written back (`knowledge_write`) sealed for its readers: the company's for every agent, a project's for
its team and the secretary. The secretary writes anywhere, a project's PM its own; the platform checks it too.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from typing import Any

from .fleet import KeySocket, KeySocketError
from .memory import Memory
from .platform import Platform

KINDS = ("GUIDELINE", "ASSET", "REFERENCE")
NAME_MAX = 256
DETAIL_MAX = 2048


def goal_context(tenant_id: str, project_id: str) -> str:
    return f"{tenant_id}/project/{project_id}/goal"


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
        opened_projects = []
        for project in projects:
            goal = None
            if project.get("goal"):
                try:
                    goal = str(keys.open_json(project["goal"], goal_context(tenant_id, project["id"]), writers))
                except KeySocketError as error:
                    self.log(f"the goal of {project.get('name')} isn't readable yet ({error})")
            opened_projects.append({
                "id": project["id"], "name": project.get("name") or project["id"], "status": project.get("status") or "", "goal": goal,
                "pm": (project.get("pm") or {}).get("name"),
                "team": [f"{member['name']} ({str(member.get('role', '')).lower().replace('_', ' ')})" for member in project.get("members") or []],
                "connectors": [connector.get("name") or connector.get("kind") for connector in project.get("connectors") or []],
                "features": list(project.get("tags") or []),
            })
        opened_items = []
        for item in found.get("items") or []:
            try:
                content = keys.open_json(item["content"], knowledge_context(tenant_id, item.get("projectId"), item["kind"]), writers)
            except KeySocketError as error:
                self.log(f"a knowledge item isn't readable yet ({error})")
                continue
            if not isinstance(content, dict) or not str(content.get("name") or "").strip():
                continue
            opened_items.append({
                "id": item["id"], "projectId": item.get("projectId"), "kind": item["kind"], "name": str(content["name"])[:NAME_MAX],
                "detail": str(content.get("detail") or "")[:DETAIL_MAX], "addedBy": item.get("addedBy"), "updatedAt": item.get("updatedAt"),
            })
        gone = {item["id"] for item in self.items} - {item["id"] for item in opened_items}
        self.projects, self.items = opened_projects, opened_items
        self.writes_company, self.writes_projects = bool(found.get("writesCompany")), list(found.get("writesProjects") or [])
        self._remember(gone)
        self._save()
        self.log(f"knowledge: {len(self.projects)} projects, {len(self.items)} items")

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

    def _remember(self, gone: set[str]) -> None:
        """Projects and knowledge as memory entries (the platform is their source: they are reinforced, never faded)."""
        project_nodes: dict[str, str] = {}
        for project in self.projects:
            attrs = {key: value for key, value in {"pm": project.get("pm"), "team": ", ".join(project.get("team") or []), "connectors": ", ".join(project.get("connectors") or []), "features": ", ".join(project.get("features") or []), "status": project.get("status")}.items() if value}
            node = self.memory.upsert("project", project["name"], project.get("goal") or "", 0.95, "platform", [f"project:{project['id']}"], attrs=attrs, scope="project", project_id=project["id"])
            if node:
                project_nodes[project["id"]] = node
        for item in self.items:
            refs = [f"knowledge:{item['id']}"] + ([item["detail"].strip()] if item["detail"].strip().startswith(("http://", "https://")) else [])
            node = self.memory.upsert(
                "document", item["name"], item["detail"], 0.95, "knowledge", refs,
                attrs={"kind": item["kind"].lower()}, scope="project" if item.get("projectId") else "company", project_id=str(item.get("projectId") or ""),
            )
            project_node = project_nodes.get(item.get("projectId") or "")
            if node and project_node:
                self.memory.relate(project_node, "documented_in", node, 0.95, "knowledge")
        for item_id in gone:
            for (node_id,) in self.memory.db.execute("select id from nodes where status = 'active' and refs like ?", (f'%"knowledge:{item_id}"%',)).fetchall():
                self.memory.retire(node_id, "removed from the company's knowledge")

    # -- writing -------------------------------------------------------------------------------------------------------

    def can_write(self, project_id: str | None) -> bool:
        return project_id in self.writes_projects if project_id else self.writes_company

    def write(self, platform: Platform, seal: Callable[[Any, str, list[str]], dict], tenant_id: str, readers: list[str], scope: str, kind: str, name: str, detail: str) -> str:
        """Adds an item, or updates the one of that name where it goes. `scope` is "company" or a project's name."""
        kind = kind.strip().upper()
        if kind not in KINDS:
            return f"Not written: the kind is one of {', '.join(KINDS)}."
        project = None if scope.strip().lower() in ("company", "") else self.project_named(scope)
        if scope.strip().lower() not in ("company", "") and not project:
            return f"Not written: no project named {scope}. Projects: {', '.join(p['name'] for p in self.projects) or 'none'}."
        project_id = project["id"] if project else None
        if not self.can_write(project_id):
            return "Not written: " + ("only the secretary writes company knowledge." if not project_id else f"only the secretary and {project['name']}'s PM write its knowledge.")
        content = {"name": name.strip()[:NAME_MAX], "detail": detail.strip()[:DETAIL_MAX]}
        if not content["name"]:
            return "Not written: give it a name."
        envelope = seal(content, knowledge_context(tenant_id, project_id, kind), readers)
        body = {**({"projectId": project_id} if project_id else {}), "kind": kind, "content": envelope}
        existing = next((item for item in self.items if item["name"].lower() == content["name"].lower() and item.get("projectId") == project_id), None)
        saved = platform.call("PUT", f"/agent-runtime/knowledge/{existing['id']}", body) if existing else platform.call("POST", "/agent-runtime/knowledge", body)
        record = {"id": saved["id"], "projectId": project_id, "kind": kind, "name": content["name"], "detail": content["detail"], "addedBy": None, "updatedAt": None}
        self.items = [item for item in self.items if item["id"] != saved["id"]] + [record]
        self._remember(set())
        self._save()
        return f"{'Updated' if existing else 'Added'} {content['name']} in {self.project_name(project_id)}'s knowledge."
