"""The platform's MCP tools as the agent's own (backend: POST /agent-runtime/mcp, every endpoint marked @McpTool): who is
in the company, the projects it reads, its tasks and connectors. Listed from the platform, so a tool added there reaches
every agent without a runtime release. Each call goes with the runtime's own agent session (fresh when it ran out),
never through the agent's terminal; what the platform keeps sealed (a project's goal, a task's content and events) is
opened here, with the agent's keys and the context the runtime works out itself, before the model sees it."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

from .knowledge import environment_context, goal_context, knowledge_context
from .platform import Platform, PlatformError

MCP_PATH = "/agent-runtime/mcp"
#-- the project of the work the tools are called for: the platform answers only within it (multi-project plan §3)
WORK_PROJECT_HEADER = "x-fleet-project"
#-- the Streamable HTTP transport answers only a client that takes both
ACCEPT = "application/json, text/event-stream"
LIST_EVERY_S = 600
RESULT_MAX = 12_000
TASK_PARTS = ("content", "progress", "outputs")
JSON_TYPES: dict[str, type] = {"string": str, "integer": int, "number": float, "boolean": bool, "array": list, "object": dict}


def is_envelope(value: Any) -> bool:
    return isinstance(value, dict) and "wraps" in value and "body" in value and "sig" in value


class PlatformTools:
    def __init__(self, platform: Platform, open_sealed: Callable[[dict, str], Any], tenant: Callable[[], str], log: Callable[[str], None]) -> None:
        self.platform = platform
        self.open_sealed = open_sealed
        self.tenant = tenant
        self.log = log
        self.listed: list[dict] = []
        self.listed_at = 0.0
        self.seq = 0

    def rpc(self, method: str, params: dict, project_id: str | None = None) -> dict:
        self.seq += 1
        answer = self.platform.call(
            "POST", MCP_PATH, {"jsonrpc": "2.0", "id": self.seq, "method": method, "params": params}, accept=ACCEPT,
            headers={WORK_PROJECT_HEADER: project_id} if project_id else None,
        )
        if not isinstance(answer, dict) or "error" in answer:
            error = (answer or {}).get("error") or {} if isinstance(answer, dict) else {}
            raise PlatformError(400, "MCP_ERROR", str(error.get("message") or answer))
        return answer.get("result") or {}

    def tools(self) -> list[dict]:
        """The platform's tools, listed again every few minutes; none (logged) while the platform can't be reached."""
        if self.listed and time.time() - self.listed_at < LIST_EVERY_S:
            return self.listed
        try:
            self.listed = [tool for tool in self.rpc("tools/list", {}).get("tools") or [] if isinstance(tool, dict) and tool.get("name")]
            self.listed_at = time.time()
        except (PlatformError, OSError, ValueError) as error:
            self.log(f"the platform's tools aren't listed: {error}")
        return self.listed

    def call(self, name: str, args: dict, project_id: str | None = None) -> str:
        result = self.rpc("tools/call", {"name": name, "arguments": args}, project_id)
        text = "".join(str(part.get("text") or "") for part in result.get("content") or [] if isinstance(part, dict))
        if result.get("isError"):
            return f"Error: {text or 'the platform refused it'}"
        value = result.get("structuredContent")
        if value is None:
            try:
                value = json.loads(text) if text else None
            except json.JSONDecodeError:
                return text[:RESULT_MAX]
        return json.dumps(self.opened(value), ensure_ascii=False, indent=1)[:RESULT_MAX]

    # -- sealed fields ------------------------------------------------------------------------------------------------

    def _open(self, envelope: dict, context: str) -> Any:
        try:
            return self.open_sealed(envelope, context)
        except Exception:  # noqa: BLE001 - one field that doesn't open leaves the rest readable
            return "[sealed: not readable for you]"

    def opened(self, value: Any, task_ref: str | None = None) -> Any:
        """The result with what is sealed for this agent opened: a task's parts (by its ref), its events (by the task's
        ref and theirs), a project's goal (by its id). Anything else sealed is left out."""
        from .tasks import event_context, task_context

        if isinstance(value, list):
            return [self.opened(item, task_ref) for item in value]
        if not isinstance(value, dict):
            return value
        tenant = self.tenant()
        out: dict = {}
        #-- a task's detail: its events are sealed by the task's ref and their own
        inner_ref = value["task"].get("ref") if isinstance(value.get("task"), dict) else task_ref
        for key, item in value.items():
            if key == "environments" and isinstance(item, list) and value.get("id"):
                #-- a project's environments: each URL sealed by the project and the environment's name
                out[key] = [{**environment, "url": self._open(environment["url"], environment_context(tenant, value["id"], str(environment.get("name"))))}
                            if isinstance(environment, dict) and is_envelope(environment.get("url")) else self.opened(environment, inner_ref) for environment in item]
                continue
            if is_envelope(item):
                if key in TASK_PARTS and value.get("ref"):
                    out[key] = self._open(item, task_context(tenant, value["ref"], key))
                elif key == "goal" and value.get("id"):
                    out[key] = self._open(item, goal_context(tenant, value["id"]))
                elif key == "envelope" and value.get("ref") and inner_ref:
                    out["content"] = self._open(item, event_context(tenant, inner_ref, value["ref"]))
                elif key == "content" and value.get("kind") and isinstance(value.get("processing"), dict):
                    #-- a knowledge item (list_knowledge): its name, and its file's; never its text here (knowledge_read)
                    content = self._open(item, knowledge_context(tenant, value.get("projectId"), value["kind"]))
                    out["name"] = content.get("name") if isinstance(content, dict) else content
                    if isinstance(content, dict) and isinstance(content.get("file"), dict):
                        out["file"] = content["file"].get("name")
                continue
            out[key] = self.opened(item, inner_ref)
        return out

    # -- as the agent's tools -----------------------------------------------------------------------------------------

    def helpers(self, project_id: str | None = None) -> list:
        """The tools for one piece of work: called for its project (`project_id`), they answer only within it."""
        from .inner import Helper

        out = []
        for tool in self.tools():
            schema = tool.get("inputSchema") or {}
            properties = schema.get("properties") or {}
            required = set(schema.get("required") or [])

            def field(spec: dict) -> tuple[type, str]:
                return JSON_TYPES.get(str(spec.get("type")), str), str(spec.get("description") or "")

            name = str(tool["name"])
            out.append(Helper(
                name,
                f"{tool.get('description') or name} (from the platform; read-only)",
                {key: field(spec) for key, spec in properties.items() if key in required},
                lambda args, name=name: self.call(name, args, project_id),
                {key: field(spec) for key, spec in properties.items() if key not in required},
            ))
        return out
