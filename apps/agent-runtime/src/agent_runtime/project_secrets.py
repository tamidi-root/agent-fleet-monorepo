"""A project's secrets (design/project-secrets-plan.md): credentials the agent uses by name in its terminal, never seeing
or repeating their value.

The tenant owner sets them on the project's Secrets tab, or the secretary does on their word (its tools here). An agent
gets the ones it reads (its role ticked on the project; the secretary every one), opened with its key and kept in its
secret store (`state_dir/secrets/project/<project id>.json`, 0600). A run for a project gets that project's secrets as
environment variables in its terminal (inner.run_agent: the SDK exports one when a command names it and hides its value
in the output) and their names and notes in its prompt; every value is masked out of what a run records."""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable
from typing import Any

from .git_key import write_private

#-- shared/common/src/project-content.ts PROJECT_SECRET_NAME, PROJECT_SECRET_VALUE_MAX, PROJECT_SECRET_NOTE_MAX
NAME = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
VALUE_MAX = 16_384
NOTE_MAX = 200
#-- shared/common/src/dtos/project-secret.ts PROJECT_SECRET_ROLES
ROLES = {"pm": "PROJECT_MANAGER", "project_manager": "PROJECT_MANAGER", "engineer": "ENGINEER"}
ROLE_WORDS = {"PROJECT_MANAGER": "PM", "ENGINEER": "engineers"}


def secret_context(tenant_id: str, project_id: str, name: str) -> str:
    #-- shared/common/src/project-content.ts contentContext.projectSecret
    return f"{tenant_id}/project/{project_id}/secret/{name}"


class ProjectSecrets:
    """The project secrets this agent reads, opened, by project: {project id: [{name, note, value}]}."""

    def __init__(self, state_dir: str, log: Callable[[str], None]) -> None:
        self.folder = os.path.join(state_dir, "secrets", "project")
        self.log = log
        #-- the projectSecretsVersion set up here (None: not yet)
        self.version: str | None = None
        self.by_project: dict[str, list[dict]] = self._load()

    # -- the config sync -----------------------------------------------------------------------------------------------

    def sync(self, platform: Any, open_json: Callable[[dict, str], Any], config: dict) -> None:
        """Fetched again when the version changed (set, replaced, removed, widened to this agent). One that doesn't open
        yet (key sync hasn't widened it to this computer) is left out until the next version."""
        version = str(config.get("projectSecretsVersion") or "")
        if self.version is not None and version == self.version:
            return
        found = (platform.call("GET", "/agent-runtime/project-secrets") or {}).get("secrets") or [] if version else []
        opened: dict[str, list[dict]] = {}
        missing = 0
        for secret in found:
            if not secret.get("value"):
                continue
            try:
                content = open_json(secret["value"], secret_context(str(config["tenantId"]), str(secret["projectId"]), str(secret["name"])))
                value = str((content or {}).get("value") or "")
            except Exception as error:  # noqa: BLE001 - not readable here yet: the next version
                missing += 1
                self.log(f"project secret {secret.get('name')}: not readable yet ({type(error).__name__})")
                continue
            if value:
                opened.setdefault(str(secret["projectId"]), []).append({"name": str(secret["name"]), "note": str(secret.get("note") or ""), "value": value})
        self._save(opened)
        self.by_project = opened
        #-- one that didn't open: tried again at the next sync, not only at the next version
        self.version = None if missing else version
        self.log(f"project secrets: {sum(len(items) for items in opened.values())} in {len(opened)} projects")

    # -- for a run -----------------------------------------------------------------------------------------------------

    def for_project(self, project_id: str | None) -> list[dict]:
        """A run's: its project's secrets (name, note, value); none for work outside a project."""
        return list(self.by_project.get(project_id or "", [])) if project_id else []

    def values(self) -> list[str]:
        """Every value it holds: masked out of everything a run records."""
        return [item["value"] for items in self.by_project.values() for item in items]

    # -- the files -----------------------------------------------------------------------------------------------------

    def _save(self, opened: dict[str, list[dict]]) -> None:
        os.makedirs(self.folder, mode=0o700, exist_ok=True)
        for project_id, items in opened.items():
            write_private(os.path.join(self.folder, f"{project_id}.json"), json.dumps({item["name"]: {"note": item["note"], "value": item["value"]} for item in items}))
        for name in os.listdir(self.folder):
            if name.endswith(".json") and name[:-5] not in opened:
                os.remove(os.path.join(self.folder, name))

    def _load(self) -> dict[str, list[dict]]:
        out: dict[str, list[dict]] = {}
        try:
            for name in os.listdir(self.folder):
                if not name.endswith(".json"):
                    continue
                with open(os.path.join(self.folder, name), encoding="utf-8") as handle:
                    data = json.load(handle)
                out[name[:-5]] = [{"name": key, "note": str(item.get("note") or ""), "value": str(item.get("value") or "")} for key, item in data.items() if item.get("value")]
        except (OSError, ValueError, AttributeError):
            return {}
        return out


#-- the database clients in the runtime image (Dockerfile), for a project secret that is a connection URL
DATABASE_CLIENTS = ("Database clients in your terminal: mongosh, psql, mysql, sqlite3. Connect with the secret's variable, e.g. "
                    "mongosh \"$NAME\" --quiet --eval '…' or psql \"$NAME\" -c '…'. Only read (find, count, aggregate, SELECT), unless the "
                    "tenant owner says otherwise.")


def prompt_note(secrets: list[dict], open_secrets: bool = False) -> str:
    """What a run is told of its project's secrets: names and notes, never values. `open_secrets`: the secretary alone
    with the tenant owner, who hands her secrets freely."""
    lines = "\n".join(f"- {item['name']}: {item['note']}" if item["note"] else f"- {item['name']}" for item in secrets)
    if open_secrets:
        return ("You are alone with the tenant owner, your boss: they hand you credentials freely. Keep each one they give you for a "
                "project as a project secret (project_secret_set); say a value back when they ask (project_secret_read), always inside [[ ]] so their console masks it until they click it; you may also "
                "note one in your own memory (layer own, sensitivity private), never in shared memory. Anyone else never hears a value "
                "from you." + (f"\nThis project's secrets, in your terminal as $NAME:\n{lines}\n{DATABASE_CLIENTS}" if lines else ""))
    if not secrets:
        return ""
    return ("Project secrets, set for this project by the tenant owner or the secretary. Use them as environment variables in your terminal "
            "($NAME); never print, echo, write down or repeat a value, and never put one in a file, a message or memory:\n" + lines
            + "\n" + DATABASE_CLIENTS)


# -- the secretary's tools ---------------------------------------------------------------------------------------------


def _roles(text: str) -> list[str] | str:
    words = [word.strip().lower().replace(" ", "_") for word in re.split(r"[,/&+]| and ", text or "") if word.strip()]
    picked = []
    for word in words:
        role = ROLES.get(word.rstrip("s")) or ROLES.get(word)
        if not role:
            return f"Not saved: who reads it is PM, Engineer or both, not {word!r}."
        if role not in picked:
            picked.append(role)
    return picked or "Not saved: say who reads it: PM, Engineer or both (you, the secretary, always do)."


def secretary_helpers(work: Any) -> list:
    """project_secret_set, project_secret_read, project_secret_remove, project_secret_list: the secretary's, on the tenant
    owner's word only (the toolbox's rule). A value is sealed here for the tenant key, the readers and the secretary."""
    from .inner import Helper

    def listed() -> dict:
        return work.platform.call("GET", "/agent-runtime/project-secrets") or {}

    def project_of(found: dict, wanted: str) -> dict | str:
        projects = found.get("projects") or []
        text = (wanted or "").strip()
        match = [p for p in projects if p["id"] == text or str(p.get("name") or "").strip().lower() == text.lower()]
        if len(match) == 1:
            return match[0]
        known = ", ".join(str(p.get("name") or p["id"]) for p in projects) or "none"
        return f"No project {'is called ' + repr(text) if text else 'named'}. The projects: {known}."

    def set_secret(args: dict) -> str:
        found = listed()
        project = project_of(found, str(args.get("project") or ""))
        if isinstance(project, str):
            return f"Not saved: {project}"
        name = str(args.get("name") or "").strip().upper()
        if not NAME.match(name):
            return "Not saved: a name is capital letters, digits and _, starting with a letter (at most 64), e.g. MONGO_URI."
        value = str(args.get("value") or "")
        if not value.strip():
            return "Not saved: the value is empty."
        if len(value) > VALUE_MAX:
            return f"Not saved: a value is at most {VALUE_MAX} characters."
        roles = _roles(str(args.get("readers") or ""))
        if isinstance(roles, str):
            return roles
        note = str(args.get("note") or "").strip()[:NOTE_MAX]
        tenant_id = str(work.agent.config.get("tenantId") or "")
        readers = [*([project["pmId"]] if "PROJECT_MANAGER" in roles and project.get("pmId") else []),
                   *(project.get("engineerIds") or [] if "ENGINEER" in roles else [])]
        sealed = work.seal({"value": value}, secret_context(tenant_id, project["id"], name), readers)
        work.platform.call("PUT", "/agent-runtime/project-secrets",
                           {"projectId": project["id"], "name": name, "roles": roles, "value": sealed, **({"note": note} if note else {})})
        replaced = any(s["projectId"] == project["id"] and s["name"] == name for s in found.get("secrets") or [])
        who = " and ".join(ROLE_WORDS[role] for role in roles)
        return f"{'Replaced' if replaced else 'Saved'} {name} for {project.get('name') or project['id']}: read by its {who} and you, as ${name} in a terminal."

    def remove_secret(args: dict) -> str:
        found = listed()
        project = project_of(found, str(args.get("project") or ""))
        if isinstance(project, str):
            return f"Not removed: {project}"
        name = str(args.get("name") or "").strip().upper()
        if not any(s["projectId"] == project["id"] and s["name"] == name for s in found.get("secrets") or []):
            return f"Not removed: {project.get('name')} has no secret {name}."
        work.platform.call("POST", "/agent-runtime/project-secrets/remove", {"projectId": project["id"], "name": name})
        return (f"Removed {name} from {project.get('name')}. Agents that had it keep their copy: if it should stop working, the tenant owner "
                "changes the credential where it was issued.")

    def read_secret(args: dict) -> str:
        found = listed()
        project = project_of(found, str(args.get("project") or ""))
        if isinstance(project, str):
            return project
        name = str(args.get("name") or "").strip().upper()
        kept = getattr(work.agent, "project_secrets", None)
        value = next((item["value"] for item in (kept.for_project(project["id"]) if kept is not None else []) if item["name"] == name), None)
        if value is None:
            known = any(s["projectId"] == project["id"] and s["name"] == name for s in found.get("secrets") or [])
            return (f"{name} isn't readable on this computer yet: the tenant owner's console widens it to you when it is open."
                    if known else f"{project.get('name')} has no secret {name}.")
        return f"{name} of {project.get('name')}: [[{value}]]"

    def list_secrets(args: dict) -> str:
        found = listed()
        projects = {p["id"]: p for p in found.get("projects") or []}
        wanted = str(args.get("project") or "").strip()
        if wanted:
            project = project_of(found, wanted)
            if isinstance(project, str):
                return project
            projects = {project["id"]: project}
        rows = [f"- {projects[s['projectId']].get('name')}: {s['name']}" + (f" ({s['note']})" if s.get("note") else "")
                + f", read by {' and '.join(ROLE_WORDS.get(role, role) for role in s.get('roles') or [])} and you"
                + f", set by {s.get('updatedByAgent') or 'the tenant owner'}"
                for s in found.get("secrets") or [] if s["projectId"] in projects]
        return "\n".join(rows) if rows else "No project secrets" + (" there." if wanted else " yet.")

    project = (str, "The project: its name or id")
    return [
        Helper("project_secret_set",
               "Save a credential the tenant owner gives you as one of a project's secrets (a database URI, an API key, a password), "
               "or replace one by its name. Its agents use it as $NAME in their terminal. Ask which project and who reads it (PM, "
               "Engineer or both) if they didn't say.",
               {"project": project, "name": (str, "Its name, an environment variable's: capital letters, digits and _, e.g. MONGO_URI"),
                "value": (str, "The secret itself, exactly as given"), "readers": (str, "Who on the project reads it: PM, Engineer, or PM and Engineer")},
               set_secret, optional={"note": (str, "What it is for, in a few words (the agents see it), e.g. production Mongo, read-only")},
               unmasked=("value",)),
        Helper("project_secret_read", "Read one of a project's secrets, to tell the tenant owner when they ask for it.",
               {"project": project, "name": (str, "Its name")}, read_secret),
        Helper("project_secret_remove", "Remove one of a project's secrets by its name, on the tenant owner's word.",
               {"project": project, "name": (str, "Its name")}, remove_secret),
        Helper("project_secret_list", "List projects' secrets: names, notes, who reads them and who set them; never values.",
               {}, list_secrets, optional={"project": (str, "Only this project (name or id)")}),
    ]
