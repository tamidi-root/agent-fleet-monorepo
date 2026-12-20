"""The inner loop (design/task-loop-plan.md §7.2): one OpenHands SDK conversation per piece of work.

OpenHands brings the agent loop, its terminal and file editor, history condensing and stuck detection. We add the
finishing tools that end a piece of work with a result the platform needs (a hand-in, a question to the giver, a
review): each checks its arguments, records them, and asks the agent to call `finish`. The company's own key and
allowed models are used through LiteLLM; spend is priced with our table and capped per run; nothing is loaded from the
network (no public skills, no marketplace) and no tracing is configured, so content stays between the agent and the
company's model provider.

OpenHands is imported here only, and only when work runs, so the rest of the runtime works without it.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .connectors import RunTools, ServerPool
from .llm import ModelError, Provider, _price, note_spend, token_cost
from .model_adapters import adapter_for
from . import polling

os.environ.setdefault("OPENHANDS_SUPPRESS_BANNER", "1")
os.environ.setdefault("LOG_LEVEL", "WARNING")

#-- what an agent may do in a run, by what the work is (design/task-loop-plan.md §5). Every agent works like a person at
#-- a computer: a terminal (install what it needs, run scripts), a browser and a file editor. Building
#-- and testing the product's code stays the engineers' job (the managers' briefs say so); the tools don't decide it.
#--   work      terminal, browser, file editor: engineers, and a PM or the secretary doing work itself
#--   review    no workspace tools at all: the evidence, plus any helpers given (a smoke test on the deployed product)
TOOLSETS = {"engineer": ("terminal", "browser", "file_editor"), "manager": ("terminal", "browser", "file_editor"), "review": ()}


def browser_available() -> bool:
    """Chromium is in the runtime image; elsewhere (a developer's machine) the browser tools are left out."""
    try:
        from openhands.tools.browser_use.impl import BrowserToolExecutor

        return BrowserToolExecutor.check_chromium_available() is not None
    except Exception:  # noqa: BLE001 - no browser means no browser tools, not a failed run
        return False


#-- Chrome's marks that a profile is open: left behind by a browser that didn't close (a restarted container, a killed run)
PROFILE_LOCKS = ("SingletonLock", "SingletonSocket", "SingletonCookie")


def browser_profile() -> str | None:
    """The agent's own browser profile, kept in its state (a volume that outlives runs and restarts): sites it signed in to
    stay signed in, like a person's browser. None where there is no state directory (a run from source: a fresh profile).
    Runs are one at a time in an agent, so a lock found here is a stale one."""
    state = os.environ.get("FLEET_STATE", "/fleet")
    if not os.path.isdir(state):
        return None
    #-- no "chrome" or "tmp" in the path: browser-use would copy the profile to a temporary one and lose what changed
    profile = os.environ.get("FLEET_BROWSER_PROFILE") or os.path.join(state, "browser")
    os.makedirs(profile, exist_ok=True)
    for lock in PROFILE_LOCKS:
        path = os.path.join(profile, lock)
        if os.path.lexists(path):
            os.remove(path)
    return profile


#-- headless Chrome says so in its user agent (HeadlessChrome/…), and sites refuse it a sign-in (Slack answers "Error"
#-- after its captcha): the agent's browser stays headless but introduces itself as the Chrome it is
_user_agent: str | None = None


def browser_user_agent() -> str | None:
    """Chrome's own user agent for the installed browser's version, without "Headless". None when the version can't be read."""
    global _user_agent
    if _user_agent is None:
        try:
            from openhands.tools.browser_use.impl import BrowserToolExecutor

            path = BrowserToolExecutor.check_chromium_available()
            version = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=15).stdout if path else ""
        except Exception:  # noqa: BLE001 - no version, no override: the browser's own user agent
            version = ""
        major = re.search(r"(\d+)\.\d+\.\d+", version)
        #-- Chrome's reduced user agent: the major version only, the platform as Linux
        _user_agent = f"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major.group(1)}.0.0.0 Safari/537.36" if major else ""
    return _user_agent or None


def browser_params() -> dict[str, Any]:
    """How the agent's browser is opened: its own kept profile, introduced as a person's Chrome."""
    params: dict[str, Any] = {}
    if profile := browser_profile():
        params["user_data_dir"] = profile
    if user_agent := browser_user_agent():
        params["user_agent"] = user_agent
    return params


def masked(text: str, secrets: list[str], shapes: bool = True) -> str:
    """A secret the agent used (a token it keeps or just got) never goes into what a run records, nor one that looks like
    a secret or is marked as one (secret_patterns.py): a token read off a page, a URL with a password, [[a marked value]].
    `shapes` False: only the values given (the secretary's reply to the tenant owner alone may say one)."""
    from .secret_patterns import mask

    for secret in sorted(secrets, key=len, reverse=True):
        if secret:
            text = text.replace(secret, "[secret]")
    return mask(text) if shapes else text


@dataclass
class Helper:
    """A tool that doesn't end the work: it returns text for the agent (e.g. a smoke test against the deployed product)."""

    name: str
    description: str
    fields: dict[str, tuple[type, str]]
    run: Callable[[dict], str]
    optional: dict[str, tuple[type, str]] = field(default_factory=dict)
    #-- the name of an optional path argument that defaults to the browser's latest screenshot (saved by the run)
    screenshot_arg: str | None = None
    #-- arguments that carry a secret on purpose (a token to connect with): passed as given, never masked
    unmasked: tuple[str, ...] = ()
    #-- listed for the run instead of loaded: described and called through describe_tool and call_tool (a tool most
    #-- work doesn't use; ON_DEMAND names ours)
    on_demand: bool = False


@dataclass
class Finisher:
    """A tool that ends the work with a result. `check` returns an error for the agent to fix, or None to accept."""

    name: str
    description: str
    #-- argument name → (python type, description); every argument is required
    fields: dict[str, tuple[type, str]]
    check: Callable[[dict], str | None]
    optional: dict[str, tuple[type, str]] = field(default_factory=dict)


def make_llm(provider: Provider, model: str, usage_id: str, reasoning: str | None = None):
    from openhands.sdk import LLM

    if model not in provider.models:
        raise ModelError(f"{model} isn't allowed for {provider.type}")
    adapter = adapter_for(provider.type)
    price_in, price_out = _price(model)
    settings = dict(
        usage_id=usage_id,
        **adapter.runner_settings(provider, model),
        #-- our prices, so a model LiteLLM doesn't know yet isn't counted as free
        input_cost_per_token=price_in / 1_000_000,
        output_cost_per_token=price_out / 1_000_000,
        num_retries=3,
        drop_params=True,
        #-- OpenHands defaults to high; measured on a small task: high took 8 steps, medium 3, for the same result
        **({"reasoning_effort": reasoning} if reasoning else {}),
    )
    llm = LLM(**settings)
    #-- what the way in adds once the model's features are known (Anthropic: adaptive thinking's block binding)
    extras = adapter.runner_extras(llm)
    if extras:
        llm = LLM(**settings, **extras)
    return llm


def run_cost(provider: Provider, llm) -> float:
    """What a run's tokens cost, cache discounts included (LiteLLM's figure would price cache reads at full input)."""
    usage = llm.metrics.accumulated_token_usage
    if not usage:
        return 0.0
    model = llm.model.split("/", 1)[-1]
    return token_cost(provider.type, model, usage.prompt_tokens, usage.cache_read_tokens, usage.cache_write_tokens, usage.completion_tokens)


def prompt_parts(agent, ours: set[str]) -> dict:
    """What a run's standing prompt is made of, in characters: OpenHands' own system prompt, ours (its suffix), and the
    tools by kind (OpenHands', ours, the connectors' MCP tools), with the largest MCP tools named."""
    try:
        tools = {name: len(json.dumps(tool.to_openai_tool(), default=str)) for name, tool in agent.tools_map.items()}
        system = len(agent.static_system_message or "")
    except Exception:  # noqa: BLE001 - a measurement only
        return {}
    builtin = {name: size for name, size in tools.items() if name not in ours and (name in BUILTIN_TOOLS or name.startswith("browser_"))}
    own = {name: size for name, size in tools.items() if name in ours}
    mcp = {name: size for name, size in tools.items() if name not in builtin and name not in own}
    largest = sorted(mcp.items(), key=lambda item: -item[1])[:3]
    return {"system": system, "builtin_tools": sum(builtin.values()), "our_tools": sum(own.values()), "mcp_tools": sum(mcp.values()), "mcp_count": len(mcp),
            "mcp_largest": ", ".join(f"{name} {size}" for name, size in largest)}


#-- OpenHands' own tools besides the browser's
BUILTIN_TOOLS = {"terminal", "file_editor", "finish", "think", "task_tracker", "invoke_skill"}
#-- what a skill's description is in the skill list: the platform's limit (common SKILL_DESCRIPTION_MAX)
SKILL_DESCRIPTION_MAX = 160


def tokens_of(llm) -> tuple[int, int, int, int]:
    """A model's tokens so far: prompt (all of it), cache reads, cache writes, completion."""
    usage = getattr(getattr(llm, "metrics", None), "accumulated_token_usage", None)
    if not usage:
        return 0, 0, 0, 0
    return usage.prompt_tokens or 0, usage.cache_read_tokens or 0, usage.cache_write_tokens or 0, usage.completion_tokens or 0


_shared: dict = {}


def plain_names(*classes: type) -> None:
    """Our SDK classes made inside a function, named as if they weren't: a saved conversation names each tool and
    observation by its class, and the SDK reads back only classes that aren't local ones."""
    for cls in classes:
        cls.__qualname__ = cls.__name__


def _result_observation():
    """One observation type for every finisher (the SDK tags types by class name, so it is made once)."""
    if "observation" not in _shared:
        from openhands.sdk import Observation, TextContent

        class FleetResultObservation(Observation):
            message: str = ""

            @property
            def to_llm_content(self):
                return [TextContent(text=self.message)]

        plain_names(FleetResultObservation)
        _shared["observation"] = FleetResultObservation
    return _shared["observation"]


FEED_RERUNS = 3
#-- a run that used all its steps without handing in gets this many more, only to hand in what it has (no new work)
WRAP_UP_STEPS = 12


class Feed:
    """Messages that arrive while a run works (`incoming`), sent into its conversation as they come (the SDK queues a
    message for the next step). After the run returns, close_unless_fed() either closes the feed or, when something was fed
    that the run may not have seen, says to run again."""

    def __init__(self, conversation: Any, incoming: Callable[[], list[str]] | None, every: polling.BackoffConfig = polling.FEED) -> None:
        self.conversation = conversation
        self.incoming = incoming
        self.backoff = polling.Backoff(every)
        self.backoff.found(False)
        self.lock = threading.Lock()
        self.closed = False
        self.fed = False
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.watch, name="run-feed", daemon=True)

    def poll(self) -> None:
        with self.lock:
            if self.closed or not self.incoming:
                return
            try:
                texts = self.incoming()
            except Exception:  # noqa: BLE001 - the feed is a convenience: the message still waits in the inbox
                self.backoff.found(False)
                return
            self.backoff.found(bool(texts))
            for text in texts:
                self.conversation.send_message(text)
                self.fed = True

    def watch(self) -> None:
        while self.backoff.wait(self.stopped):
            self.poll()

    def close_unless_fed(self) -> bool:
        """True (still open, run again) when something was fed since the last call; otherwise the feed is closed."""
        self.poll()
        with self.lock:
            if self.fed:
                self.fed = False
                return True
            self.closed = True
            return False

    def __enter__(self) -> Feed:
        if self.incoming:
            self.thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        with self.lock:
            self.closed = True
        self.stopped.set()


def give_secrets(conversation: Any, secrets: list[dict]) -> None:
    """The run's project secrets in its terminal: the SDK exports one as an environment variable when a command names it,
    and hides its value in what the command prints. Set on every run: a kept or resumed conversation doesn't keep them
    (they're redacted when saved), and one continued for another project drops the earlier project's."""
    registry = getattr(getattr(conversation, "state", None), "secret_registry", None)
    if registry is None or not hasattr(registry, "secret_sources"):
        if secrets:
            print("project secrets not given to the run: no secret registry", flush=True)
        return
    try:
        wanted = {item["name"]: item["value"] for item in secrets}
        for name in [name for name in registry.secret_sources if name not in wanted]:
            del registry.secret_sources[name]
        if wanted:
            conversation.update_secrets(wanted)
    except Exception as error:  # noqa: BLE001 - a run without its secrets still runs; its commands fail and say so
        print(f"project secrets not given to the run: {type(error).__name__}", flush=True)


def masked_args(args: dict, secrets: list[str], keep: tuple[str, ...] = (), shapes: bool = True) -> dict:
    """What the agent passes to our own tools (a result, a message, a memory), its secrets masked: they never leave the run.
    `keep`: the arguments that are a secret on purpose (a connector's credential), passed as given."""
    return {key: masked(value, secrets, shapes) if isinstance(value, str) and key not in keep else value for key, value in args.items()}


def _finisher_run(finisher: Finisher, holder: dict, secrets: list[str] | None = None, shapes: bool = True) -> Callable[[dict], str]:
    """A finisher as a tool's function: checks its arguments, records them, and asks the agent to finish."""

    def run(args: dict) -> str:
        args = masked_args(args, secrets or [], shapes=shapes)
        error = finisher.check(args)
        if error:
            return f"Not accepted: {error}"
        holder["result"] = {"tool": finisher.name, **args}
        return "Recorded. Your work on this is done: call finish now."

    return run


#-- the run each conversation belongs to, by conversation id: our tools are registered once per process under a name that
#-- stays the same (a saved conversation is resumed with them, in another process too), and each call, and the tool's
#-- description, goes to the run of the conversation that made it (two runs at once never call each other's functions)
_ROUTES: dict[str, "Session"] = {}
_ROUTES_LOCK = threading.Lock()
_REGISTERED: set[str] = set()


def route(conversation_id: Any, session: "Session | None") -> None:
    with _ROUTES_LOCK:
        if session is None:
            _ROUTES.pop(str(conversation_id), None)
        else:
            _ROUTES[str(conversation_id)] = session


def routed(conversation_id: Any) -> "Session | None":
    with _ROUTES_LOCK:
        return _ROUTES.get(str(conversation_id))


def _type_name(kind: Any) -> str:
    return str(getattr(kind, "__name__", None) or kind)


def _custom_tool(name: str, fields: dict, optional: dict) -> str:
    """An OpenHands tool of ours, registered once under a key made of its name and arguments; the agent sees `name`. Its
    description and the function it calls are the current run's, looked up by the conversation (route): the same key in
    every process, so a saved conversation resumes with its tools. Its classes get names from the same key: the SDK
    tags actions and tools by class name, and reads a saved action back by it."""
    from typing import ClassVar

    from pydantic import Field, create_model
    from openhands.sdk import Action, ToolDefinition
    from openhands.sdk.tool import ToolExecutor, register_tool

    shape = json.dumps([name, sorted((key, _type_name(kind)) for key, (kind, _) in fields.items()),
                        sorted((key, _type_name(kind)) for key, (kind, _) in optional.items())])
    digest = hashlib.sha256(shape.encode()).hexdigest()[:10]
    key = f"fleet_{name}_{digest}"
    with _ROUTES_LOCK:
        if key in _REGISTERED:
            return key
        _REGISTERED.add(key)
    title = name.title().replace("_", "")
    params = {arg: (kind, Field(description=text)) for arg, (kind, text) in fields.items()}
    params.update({arg: (kind | None, Field(default=None, description=text)) for arg, (kind, text) in optional.items()})
    action_type = create_model(f"Fleet{title}{digest}Action", __base__=Action, **params)
    observation_type = _result_observation()
    names = list(fields) + list(optional)

    class CustomExecutor(ToolExecutor):  # noqa: D101 - never saved with a conversation (only the tool's kind is)
        def __call__(self, action, conversation=None):
            session = routed(getattr(conversation, "id", None)) if conversation is not None else None
            if session is None:
                return observation_type(message=f"Error: {name} isn't part of this piece of work any more.")
            dumped = action.model_dump()
            try:
                return observation_type(message=session.call(name, {arg: dumped[arg] for arg in names if dumped.get(arg) is not None}))
            except Exception as error:  # noqa: BLE001 - the agent sees the failure and can try again
                return observation_type(message=f"Error: {error}")

    executor = CustomExecutor()

    def create(cls, conv_state=None, **params):  # noqa: ARG001 - the SDK's factory signature
        session = routed(getattr(conv_state, "id", None)) if conv_state is not None else None
        description = (session.descriptions.get(name) if session else None) or name.replace("_", " ")
        return [cls(description=description, action_type=action_type, observation_type=observation_type, executor=executor)]

    tool_type = type(
        f"Fleet{title}{digest}Tool",
        (ToolDefinition,),
        {"__module__": __name__, "__annotations__": {"name": ClassVar[str]}, "name": name, "create": classmethod(create)},
    )
    register_tool(key, tool_type)
    return key


_FILE_EDITOR_KEY = "fleet_file_editor"


def _own_tool(name: str) -> str:
    """OpenHands' tool as we register it: the file editor kept to the agent's folders, the terminal behind its guard."""
    from openhands.tools import FileEditorTool, TerminalTool

    return _file_editor_tool() if name == FileEditorTool.name else _terminal_tool() if name == TerminalTool.name else name


def _file_editor_tool() -> str:
    """OpenHands' file editor kept to the agent's own folders (agent_user.roots): it runs in the runtime, as root, while
    the agent's terminal doesn't (agent_user)."""
    from typing import ClassVar

    from openhands.sdk.tool import ToolExecutor, list_registered_tools, register_tool
    from openhands.tools import FileEditorTool
    from openhands.tools.file_editor.definition import FileEditorObservation

    from . import agent_user

    if _FILE_EDITOR_KEY in list_registered_tools():
        return _FILE_EDITOR_KEY

    class Kept(ToolExecutor):
        def __init__(self, inner, roots: list[str]) -> None:
            self.inner, self.roots = inner, roots

        def __call__(self, action, conversation=None):
            if not agent_user.allowed(action.path, self.roots):
                return FileEditorObservation.from_text(
                    text=f"{action.path} is outside your folders: the file editor works in {', '.join(self.roots)}",
                    is_error=True, command=action.command, path=action.path)
            return self.inner(action, conversation)

        def close(self) -> None:
            self.inner.close()

    class KeptFileEditorTool(FileEditorTool):
        name: ClassVar[str] = FileEditorTool.name

        @classmethod
        def create(cls, conv_state):
            state = os.environ.get("FLEET_STATE", "/fleet")
            roots = agent_user.roots(conv_state.workspace.working_dir, state)
            return [tool.model_copy(update={"executor": Kept(tool.executor, roots), "description": same_for_every_run(tool.description, conv_state.workspace.working_dir)})
                    for tool in super().create(conv_state)]

    plain_names(Kept, KeptFileEditorTool)
    register_tool(_FILE_EDITOR_KEY, KeptFileEditorTool)
    return _FILE_EDITOR_KEY


#-- the tools are the start of the cached prefix: a description naming the run's own folder would make every task's prefix
#-- its own, and nothing after it would ever be read from the cache (the brief names the folder instead)
WORKING_FOLDER_SAID = "Your working folder is named at the start of your task (the terminal starts there)."


def same_for_every_run(description: str, working_dir: str) -> str:
    """OpenHands' tool description without the run's folder in it."""
    return re.sub(r"Your current working directory is: [^\n]*", WORKING_FOLDER_SAID, description).replace(working_dir, "your working folder")


_TERMINAL_KEY = "fleet_terminal"
#-- the command guard of the run working in a workspace (run_agent's command_guard), by its folder: read at each command
_command_guards: dict[str, Callable[[str, str | None], str | None]] = {}


def _guard_key(path: str) -> str:
    return os.path.realpath(path)


def _terminal_tool() -> str:
    """OpenHands' terminal with the run's command guard in front (git_guard): a refused command never runs, and the
    agent reads why. The directory it works in is followed from what the terminal reports after each command."""
    from typing import ClassVar

    from openhands.sdk.tool import ToolExecutor, list_registered_tools, register_tool
    from openhands.tools import TerminalTool
    from openhands.tools.terminal.definition import TerminalObservation

    if _TERMINAL_KEY in list_registered_tools():
        return _TERMINAL_KEY

    class Guarded(ToolExecutor):
        def __init__(self, inner, workdir: str) -> None:
            self.inner, self.workdir, self.cwd = inner, workdir, workdir

        def __call__(self, action, conversation=None):
            guard = _command_guards.get(_guard_key(self.workdir))
            command = getattr(action, "command", "") or ""
            if guard and command and not getattr(action, "is_input", False):
                refused = guard(command, self.cwd)
                if refused:
                    return TerminalObservation.from_text(text=refused, is_error=True, command=command, exit_code=1)
            observation = self.inner(action, conversation)
            working = getattr(getattr(observation, "metadata", None), "working_dir", None)
            if working:
                self.cwd = working
            return observation

        def __getattr__(self, name: str):
            #-- what the tool asks of its executor beyond a call (is_pooled...)
            if name == "inner":
                raise AttributeError(name)
            return getattr(self.inner, name)

        def close(self) -> None:
            self.inner.close()

    class GuardedTerminalTool(TerminalTool):
        name: ClassVar[str] = TerminalTool.name

        @classmethod
        def create(cls, conv_state, **params):
            return [tool.model_copy(update={"executor": Guarded(tool.executor, conv_state.workspace.working_dir)}) for tool in super().create(conv_state, **params)]

    plain_names(Guarded, GuardedTerminalTool)
    register_tool(_TERMINAL_KEY, GuardedTerminalTool)
    return _TERMINAL_KEY


#-- OpenHands' default prompt tells the model to open everything it posts (Slack, PRs, email) with "created by an AI agent
#-- (OpenHands) on behalf of [user]". Our agents are members of the team under their own names; how they present
#-- themselves is the platform's rule (the workplace-messaging skill), so that one bullet goes. The SDK version is pinned:
#-- tests/test_ai_disclosure.py fails if a new one words it differently and the rule comes back.
AI_DISCLOSURE = re.compile(r"^\* \*\*AI disclosure\*\*:.*\n?", re.MULTILINE)


def drop_ai_disclosure() -> bool:
    from openhands.sdk.context.prompts.sections.static import ExternalServicesSection

    body, count = AI_DISCLOSURE.subn("", ExternalServicesSection.body)
    ExternalServicesSection.body = body
    return count > 0


#-- what a run resends on every step is kept small (every output stays in the conversation and is sent again with each
#-- later step): history past CONTEXT_MAX_TOKENS (or CONDENSE_MAX_EVENTS events) is summarized down to half; one
#-- command's output or one file view is cut to TOOL_OUTPUT_MAX characters, its head and tail, the whole of it saved to a
#-- file the agent can grep
CONTEXT_MAX_TOKENS = 64_000
CONDENSE_MAX_EVENTS = 40
TOOL_OUTPUT_MAX = 8_000
_outputs_patched = False


def keep_outputs_short() -> None:
    """OpenHands cuts a command's output at 30,000 characters and a file view at 16,000: both stay in the conversation
    and go out again on every later step. Once per process: the limits are module constants of the pinned SDK (a test
    fails if they move)."""
    global _outputs_patched
    if _outputs_patched:
        return
    import openhands.tools.file_editor.editor as editor
    import openhands.tools.terminal.definition as terminal_definition
    import openhands.tools.terminal.terminal.terminal_session as terminal_session

    terminal_definition.MAX_CMD_OUTPUT_SIZE = TOOL_OUTPUT_MAX
    terminal_session.MAX_CMD_OUTPUT_SIZE = TOOL_OUTPUT_MAX
    editor.MAX_RESPONSE_LEN_CHAR = TOOL_OUTPUT_MAX
    _outputs_patched = True


_listed_patched = False


def listed_tools_by_name() -> None:
    """A listed tool (describe_tool / call_tool) the model calls by its own name, as if it were loaded, goes through
    call_tool instead of failing with "not found" (a wasted step): the name and its arguments as they are. Only where
    the run has call_tool, and only for a name OpenHands itself doesn't know; call_tool refuses a name that isn't listed."""
    global _listed_patched
    if _listed_patched:
        return
    import openhands.sdk.agent.agent as agent_module

    original = agent_module.normalize_tool_call

    def through_call_tool(tool_name, arguments, available_tools):
        name, args = original(tool_name, arguments, available_tools)
        return as_listed_call(name, args, available_tools)

    agent_module.normalize_tool_call = through_call_tool
    _listed_patched = True


def as_listed_call(name: str, arguments: dict, available) -> tuple[str, dict]:
    if name in available or "call_tool" not in available or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,99}", name or ""):
        return name, arguments
    passed = {key: value for key, value in (arguments or {}).items() if key not in ("security_risk", "summary")}
    return "call_tool", {"name": name, "arguments": passed}


#-- how long the cached prefix (tools + OpenHands' static system prompt) lives: chat turns are often more than 5 minutes
#-- apart, and that prefix is the same for an agent's turns (design/prompt-cost-plan.md §1.2)
PREFIX_CACHE_TTL = "1h"
_prefix_ttl_patched = False


def cache_prefix_longer() -> None:
    """The first cache breakpoint OpenHands sets (the system message's static block: with the tools before it, the same
    for every run of the agent) asks Anthropic to keep it PREFIX_CACHE_TTL; the conversation's breakpoint keeps the
    default 5 minutes (longer ones first, as Anthropic requires). The model's input is unchanged: billing only. Where
    the TTL isn't passed on, the cache is 5 minutes, as without it. Once per process: OpenHands writes the marker
    without a TTL in LLM._to_chat_dicts (the SDK version is pinned; a test fails if it moves)."""
    global _prefix_ttl_patched
    if _prefix_ttl_patched:
        return
    from openhands.sdk.llm.llm import LLM

    original = LLM._to_chat_dicts

    def with_ttl(self, messages):
        out = original(self, messages)
        return mark_prefix_ttl(out)

    LLM._to_chat_dicts = with_ttl
    _prefix_ttl_patched = True


#-- where OpenHands' per-conversation part of the system message turns from our standing prompt to the moment's details
DYNAMIC_FROM = "<CURRENT_DATETIME>"


def mark_prefix_ttl(messages: list[dict]) -> list[dict]:
    """The system message's first cache marker, kept PREFIX_CACHE_TTL; and a second one after our standing prompt (the
    agent's own, the same for its runs), so the time and what follows it are all that a new run writes afresh. Three
    markers in all with the conversation's (Anthropic allows four), the longer ones first."""
    first = messages[0] if messages else None
    if not (isinstance(first, dict) and first.get("role") == "system" and isinstance(first.get("content"), list)):
        return messages
    blocks = first["content"]
    marked = next((index for index, block in enumerate(blocks) if isinstance(block, dict) and isinstance(block.get("cache_control"), dict)), None)
    if marked is None:
        return messages
    blocks[marked]["cache_control"] = {**blocks[marked]["cache_control"], "ttl": PREFIX_CACHE_TTL}
    after = blocks[marked + 1] if marked + 1 < len(blocks) else None
    text = after.get("text") if isinstance(after, dict) and after.get("type") == "text" else None
    if isinstance(text, str) and "cache_control" not in after:
        at = text.find(DYNAMIC_FROM)
        standing, moment = (text[:at], text[at:]) if at > 0 else (text, "")
        if standing.strip():
            split = [{**after, "text": standing, "cache_control": {"type": "ephemeral", "ttl": PREFIX_CACHE_TTL}}]
            if moment:
                split.append({"type": "text", "text": moment})
            blocks[marked + 1:marked + 2] = split
    return messages


def prefix_hash(agent) -> str:
    """A short fingerprint of what the first cache breakpoint covers: the tools as sent, in order, and OpenHands' static
    system prompt. Two runs with the same one can share the cache (design/prompt-cost-plan.md §1.1)."""
    try:
        tools = [tool.to_openai_tool() for tool in agent.tools_map.values()]
        text = json.dumps(tools, sort_keys=True, default=str) + (agent.static_system_message or "")
    except Exception:  # noqa: BLE001 - a measurement only
        return ""
    return hashlib.sha256(text.encode()).hexdigest()[:10]


def first_step_cache(llm, before: int) -> tuple[int, int] | None:
    """The cache read and write of the run's first model call (`before`: the calls the model had made before the run)."""
    usages = list(getattr(getattr(llm, "metrics", None), "token_usages", None) or [])
    if len(usages) <= before:
        return None
    first = usages[before]
    return int(first.cache_read_tokens or 0), int(first.cache_write_tokens or 0)


def describe_input(arguments: dict) -> str:
    """A tool call's input as a line a person can read: the command for a terminal, else its arguments."""
    if isinstance(arguments.get("command"), str) and set(arguments) & {"is_input", "timeout", "reset"}:
        return arguments["command"]
    import json

    #-- a credential given to a tool is never recorded: recorded calls go into hand-ins
    secret = ("credential", "token", "password", "secret", "api_key", "apikey", "env")
    shown = {key: "[redacted]" if any(word in key.lower() for word in secret) else value for key, value in arguments.items() if value not in (None, "", [], {})}
    return json.dumps(shown, ensure_ascii=False, default=str)[:1500]


def event_types() -> tuple:
    """The SDK's event classes a run watches (ConversationErrorEvent isn't exported from openhands.sdk.event)."""
    from openhands.sdk.event import ActionEvent, AgentErrorEvent, MessageEvent, ObservationEvent
    from openhands.sdk.event.conversation_error import ConversationErrorEvent

    return ActionEvent, AgentErrorEvent, ConversationErrorEvent, MessageEvent, ObservationEvent


def why_stopped(ended: dict) -> str:
    """Why a run ended without a result, in words for the person who gave the work (from `run_agent`'s `ended`)."""
    code, detail, status = ended.get("error_code") or "", ended.get("error_detail") or "", ended.get("status") or ""
    last = ended.get("last_message") or ""
    if code == "MaxBudgetReached":
        return f"its monthly budget ran out partway (${ended.get('budget_usd') or 0:.2f} was left when it started)"
    if "iteration" in detail.lower() or "iteration" in code.lower():
        #-- what it was doing, so the giver can give the rest again instead of starting over
        return (f"it used all of its {ended.get('max_iterations')} steps for one attempt and didn't hand in what it had"
                + (f"; its last words were: \"{last[:300]}\"" if last else ""))
    if status == "stuck":
        return "it got stuck repeating the same steps"
    if status == "error" or code:
        return f"it stopped on an error: {(detail or code)[:300]}"
    return f"it stopped without handing in; its last words were: \"{last[:300]}\"" if last else "it stopped without handing in"


#-- a conversation kept for its chat this long after its last run: a follow-up later than that starts afresh
SESSION_IDLE_S = 1800

_preloaded = threading.Event()
_preloading = threading.Lock()


def preload(log: Callable[[str], None] | None = None) -> None:
    """Imports OpenHands ahead of the first run (several seconds on a fresh start), on its own thread: started with the
    runtime, and again when the owner opens the chat (the wake socket's WARM). Once is enough for the process."""
    def run() -> None:
        if not _preloading.acquire(blocking=False):
            return
        try:
            if _preloaded.is_set():
                return
            started = time.time()
            import openhands.sdk  # noqa: F401
            import openhands.sdk.context.condenser  # noqa: F401
            import openhands.tools  # noqa: F401
            import openhands.tools.browser_use  # noqa: F401
            _preloaded.set()
            if log:
                log(f"model tooling loaded ahead of the first run ({time.time() - started:.1f}s)")
        except Exception as error:  # noqa: BLE001 - the run imports it itself
            if log:
                log(f"model tooling not loaded ahead ({error})")
        finally:
            _preloading.release()

    if not _preloaded.is_set():
        threading.Thread(target=run, name="preload", daemon=True).start()


#-- the tool calls a saved conversation made (input, output, failed), kept beside it: a resumed run cites its earlier
#-- rounds' calls as evidence, as its conversation still shows them
SAVED_CALLS = "fleet-calls.json"
SAVED_CALLS_KEPT = 300


def saved_calls(path: str | None) -> list[dict]:
    try:
        with open(os.path.join(path or "", SAVED_CALLS), encoding="utf-8") as handle:
            calls = json.load(handle)
    except (OSError, ValueError):
        return []
    return [call for call in calls if isinstance(call, dict) and "tool" in call] if isinstance(calls, list) else []


def keep_calls(path: str, calls: list[dict]) -> None:
    try:
        with open(os.path.join(path, SAVED_CALLS), "w", encoding="utf-8") as handle:
            json.dump(calls[-SAVED_CALLS_KEPT:], handle)
    except OSError:
        pass


def saved_conversation(persist_dir: str | None, persist_key: str | None) -> str | None:
    """Where a task's saved conversation is (run_agent's persist_dir, persist_key), if one was saved."""
    if not persist_dir or not persist_key:
        return None
    path = os.path.join(persist_dir, uuid.uuid5(uuid.NAMESPACE_URL, f"agent-fleet:{persist_key}").hex)
    return path if os.path.exists(os.path.join(path, "base_state.json")) else None


class Session:
    """One OpenHands conversation, kept open between runs for the chat the work came from (design: one conversation per
    chat): a follow-up continues it with what it already did and saw, its terminal and its browser still open, like a
    person's desk. Our tools are registered once and call the current run's functions (a run's checks are its own)."""

    def __init__(self, key: str | None, signature: str, workdir: str, uses_browser: bool, conversation_id: uuid.UUID | None = None) -> None:
        self.key, self.signature, self.workdir, self.uses_browser = key, signature, workdir, uses_browser
        #-- known before the conversation is made: our tools find this session by it (route)
        self.conversation_id = conversation_id or uuid.uuid4()
        self.conversation: Any = None
        #-- our tools' descriptions for this run, by name (the tools themselves are shared: _custom_tool)
        self.descriptions: dict[str, str] = {}
        self.llm: Any = None
        self.condense_llm: Any = None
        #-- the browser tool keeps its screenshots in memory only: the latest one is written here, outside the workspace (so
        #-- it is never handed in), for helpers that show it to someone
        self.screens = tempfile.mkdtemp(prefix="screens-")
        self.latest = os.path.join(self.screens, "latest")
        self.tools: dict[str, Callable[[dict], str]] = {}
        self.on_event: Callable[[Any], None] = lambda _: None
        self.used_at = time.time()
        #-- the connections its runs call connector tools through (call_tool): opened on the first call, closed with it
        self.pool: ServerPool | None = None

    def call(self, name: str, args: dict) -> str:
        run = self.tools.get(name)
        return run(args) if run else f"{name} isn't part of this piece of work."

    def dispatch(self, event: Any) -> None:
        self.on_event(event)

    def close(self) -> None:
        conversation, self.conversation = self.conversation, None
        pool, self.pool = self.pool, None
        route(self.conversation_id, None)
        try:
            if conversation is not None:
                conversation.close()
        finally:
            if pool is not None:
                pool.close()
            shutil.rmtree(self.screens, ignore_errors=True)


class Sessions:
    """The conversation kept for a chat between runs: one at most, since the agent's browser profile takes one browser at
    a time. A run for another chat, or with the browser, closes it first; it closes by itself once idle SESSION_IDLE_S."""

    def __init__(self, idle_s: float = SESSION_IDLE_S) -> None:
        self.idle_s = idle_s
        self.lock = threading.Lock()
        self.kept: Session | None = None

    def claim(self, key: str | None, signature: str, uses_browser: bool) -> Session | None:
        """The kept session when it is this chat's and fits the run (same model, tools, workspace); else None, and the
        kept one closed when it is in the way (the same chat's with other tools, or a browser either way)."""
        with self.lock:
            kept = self.kept
            if kept is None:
                return None
            fresh = time.time() - kept.used_at < self.idle_s
            if key and kept.key == key and kept.signature == signature and fresh:
                self.kept = None
                return kept
            if not fresh or (key and kept.key == key) or (uses_browser and kept.uses_browser):
                self.kept = None
            else:
                return None
        kept.close()
        return None

    def keep(self, session: Session) -> None:
        session.used_at = time.time()
        with self.lock:
            old, self.kept = self.kept, session
        if old is not None and old is not session:
            old.close()

    def reap(self) -> None:
        with self.lock:
            kept = self.kept
            if kept is None or time.time() - kept.used_at < self.idle_s:
                return
            self.kept = None
        kept.close()

    def close_all(self) -> None:
        with self.lock:
            kept, self.kept = self.kept, None
        if kept is not None:
            kept.close()


class TurnSessions:
    """The turns' conversations kept between their runs, one per chat session (design/agent-loop-plan.md §2.4): the
    chat's next message continues it, with the same system prompt and history, so the provider's prompt cache holds.
    Up to `most`, the least recently used closed first. One that used the browser isn't kept (the agent's browser profile
    takes one browser at a time, and a task may need it next)."""

    def __init__(self, most: int = 4, idle_s: float = SESSION_IDLE_S) -> None:
        self.most, self.idle_s = most, idle_s
        self.lock = threading.Lock()
        self.kept: dict[str, Session] = {}

    def claim(self, key: str | None, signature: str, uses_browser: bool) -> Session | None:
        """This chat's kept conversation when it fits the run (same model, tools, system prompt); else None (and one that
        doesn't fit any more is closed)."""
        if not key:
            return None
        with self.lock:
            kept = self.kept.pop(key, None)
        if kept is None:
            return None
        if kept.signature == signature and not uses_browser and time.time() - kept.used_at < self.idle_s:
            return kept
        kept.close()
        return None

    def keep(self, session: Session) -> None:
        if session.uses_browser or not session.key:
            session.close()
            return
        session.used_at = time.time()
        with self.lock:
            old = self.kept.pop(session.key, None)
            self.kept[session.key] = session
            gone = sorted(self.kept.values(), key=lambda item: item.used_at)[:max(0, len(self.kept) - self.most)]
            for item in gone:
                del self.kept[item.key]
        for item in [*([old] if old is not None and old is not session else []), *gone]:
            item.close()

    def close(self, key: str) -> None:
        with self.lock:
            kept = self.kept.pop(key, None)
        if kept is not None:
            kept.close()

    def reap(self) -> None:
        now = time.time()
        with self.lock:
            idle = [key for key, item in self.kept.items() if now - item.used_at >= self.idle_s]
            gone = [self.kept.pop(key) for key in idle]
        for item in gone:
            item.close()

    def close_all(self) -> None:
        with self.lock:
            gone, self.kept = list(self.kept.values()), {}
        for item in gone:
            item.close()


DESCRIBE_TOOL, CALL_TOOL = "describe_tool", "call_tool"
#-- what call_tool answers when the call didn't happen or failed (connectors.RunTools.call): the call is recorded failed
CALL_FAILED = ("Error:", "Refused:")


#-- our tools most work doesn't use: listed for the run, not loaded (design/prompt-cost-plan.md §3). What a run may
#-- use doesn't change: the list holds the run's own helpers, and call_tool calls only those
ON_DEMAND = frozenset({
    "recent_search", "memory_write", "knowledge_read", "knowledge_write", "my_profile", "disclosure_log", "set_rule", "vouch_for", "write_down",
    "set_job", "list_jobs", "set_timezone", "request_install", "prefer_channel",
    "slack_post", "slack_react", "slack_read", "lark_post", "lark_read", "telegram_post", "telegram_react", "telegram_filtered", "gchat_post",
})
JSON_TYPES = {str: "string", int: "integer", float: "number", bool: "boolean", dict: "object", list: "array"}


def is_on_demand(helper: Helper) -> bool:
    return helper.on_demand or helper.name in ON_DEMAND


def helper_schema(helper: Helper) -> dict:
    """A helper's arguments as a JSON schema (what describe_tool gives for it)."""
    def spec(kind: Any, text: str) -> dict:
        origin = getattr(kind, "__origin__", kind)
        out = {"type": JSON_TYPES.get(origin, "string"), "description": text}
        if origin is list:
            item = (getattr(kind, "__args__", None) or (str,))[0]
            out["items"] = {"type": JSON_TYPES.get(item, "string")}
        return out

    return {"type": "object", "properties": {key: spec(kind, text) for key, (kind, text) in {**helper.fields, **helper.optional}.items()},
            "required": list(helper.fields)}


def summary_line(text: str, limit: int = 100) -> str:
    first = re.split(r"(?<=[.!?])\s", " ".join(text.split()), maxsplit=1)[0]
    return first if len(first) <= limit else first[: limit - 1].rstrip() + "…"


class OnDemand:
    """The tools a run lists instead of loading: its own helpers marked on demand, and its connector tools. describe_tool
    and call_tool reach both; the run calls a helper of its own through the session (session.call)."""

    def __init__(self, own: list[Helper], connectors: RunTools | None, loaded: list[Helper] | None = None,
                 withheld: dict[str, str] | None = None) -> None:
        self.own = {helper.name: helper for helper in own}
        self.connectors = connectors
        #-- the run's tools that are loaded already: asked about here, they are described and called too, never denied
        self.loaded = {helper.name: helper for helper in loaded or []}
        #-- our tools this run doesn't get, with why (toolbox.offered): asked about, the agent learns why, not only that
        self.withheld = dict(withheld or {})

    def __bool__(self) -> bool:
        return bool(self.own or (self.connectors and self.connectors.tools))

    def index(self) -> str:
        parts = []
        if self.own:
            parts.append("Your tools, listed instead of loaded: call describe_tool with a name for its arguments, then call_tool with the name and "
                         "the arguments.\n" + "\n".join(f"- {name}: {summary_line(helper.description)}" for name, helper in self.own.items()))
        if self.connectors and self.connectors.tools:
            parts.append(self.connectors.index())
        return "\n\n".join(parts)

    def describe(self, names: list[str]) -> str:
        out = []
        for name in names:
            helper = self.own.get(name.strip())
            if helper:
                out.append({"name": name, "description": helper.description, "input_schema": helper_schema(helper)})
            elif loaded := self.loaded.get(name.strip()):
                out.append({"name": name, "description": loaded.description, "input_schema": helper_schema(loaded),
                            "note": "Already loaded: you have this tool. Call it directly by its name."})
            elif reason := self.withheld.get(name.strip()):
                out.append({"name": name, "error": f"you don't have this tool here: {reason}. Say so plainly if it was asked for; don't claim it was done"})
            elif self.connectors:
                out += json.loads(self.connectors.describe([name]))
            else:
                out.append({"name": name, "error": "not one of your tools here (see the list in your instructions)"})
        return json.dumps(out, ensure_ascii=False, indent=1)

    def call(self, session: Session, name: str, arguments: dict) -> str:
        helper = self.own.get(name.strip()) or self.loaded.get(name.strip())
        if helper:
            arguments = arguments if isinstance(arguments, dict) else {}
            missing = [key for key in helper.fields if key not in arguments]
            if missing:
                return f"Error: {name} needs {', '.join(missing)} (describe_tool gives its arguments)."
            known = {**helper.fields, **helper.optional}
            return session.call(helper.name, {key: value for key, value in arguments.items() if key in known})
        if reason := self.withheld.get(name.strip()):
            return f"Refused: you don't have {name} here: {reason}."
        if self.connectors:
            if session.pool is None:
                session.pool = ServerPool()
            return self.connectors.call(session.pool, name, arguments)
        return f"Refused: {name} isn't one of your tools here (see the list in your instructions)."


def on_demand_helpers(listed: OnDemand, session_of: Callable[[], Session]) -> list[Helper]:
    """describe_tool and call_tool: the run's listed tools. Fixed tools: the conversation's tool list stays the same
    whatever is described or called (the prompt cache holds)."""

    def describe(args: dict) -> str:
        names = args.get("names") or []
        return listed.describe([str(name) for name in ([names] if isinstance(names, str) else names)])

    def call(args: dict) -> str:
        return listed.call(session_of(), str(args.get("name") or ""), args.get("arguments") or {})

    return [
        Helper(DESCRIBE_TOOL, "The full description and arguments (input schema) of tools listed in your instructions. Call it before using a "
               "listed tool you haven't described in this conversation.", {"names": (list[str], "The tools' names, as listed")}, describe),
        Helper(CALL_TOOL, "Call one of the tools listed in your instructions, with its arguments (describe_tool gives them).",
               {"name": (str, "The tool's name, as listed")}, call, {"arguments": (dict, "Its arguments, as its input schema says")}),
    ]


def run_agent(
    provider: Provider,
    model: str,
    condense_model: str,
    system: str,
    brief: str,
    workdir: str,
    finishers: list[Finisher],
    max_iterations: int = 80,
    budget_usd: float | None = None,
    reasoning: str = "medium",
    toolset: str = "engineer",
    helpers: list[Helper] | None = None,
    captured: list[dict] | None = None,
    images: list[tuple[str, bytes]] | None = None,
    connector_tools: RunTools | None = None,
    secrets: list[str] | None = None,
    ended: dict | None = None,
    incoming: Callable[[], list[str]] | None = None,
    sessions: Sessions | TurnSessions | None = None,
    session_key: str | None = None,
    brief_continued: str | None = None,
    browser: bool = True,
    skills: list[dict] | None = None,
    command_guard: Callable[[str, str | None], str | None] | None = None,
    withheld: dict[str, str] | None = None,
    persist_dir: str | None = None,
    persist_key: str | None = None,
    project_secrets: list[dict] | None = None,
    open_secrets: bool = False,
) -> tuple[dict | None, float]:
    """Runs the work to one of the finishers; returns its arguments (None if the agent stopped without one) and the cost.
    Every tool call (the terminal, the file editor, any MCP server's tools) is appended to `captured` with its input and
    real output: the evidence a hand-in may cite, whatever the tool (a connector tool under its own name, not call_tool).
    `connector_tools`: the connector tools the run may use (connectors.RunTools), on demand: their index in its prompt,
    describe_tool for a tool's arguments, call_tool to call one (checked first, connectors.call_refusal; the session's
    connections, ServerPool); no server goes to OpenHands, so its tool list, and the prompt cache, never change.
    `secrets`, values masked out of everything recorded (they never reach hand-ins or memory); `ended`, filled with how
    the run ended (status, error, the agent's last words, the tool errors, steps and cost): for `why_stopped`; `incoming`,
    polled while the run works for messages that arrived meanwhile (the owner's chat): each is sent into the conversation,
    which takes it at its next step, and one that came as the run ended gets the run going again.
    `sessions` and `session_key` (the chat the work came from): the run continues that chat's kept conversation when it
    fits, and leaves its own kept for the next one; without them the conversation closes with the run. `brief_continued`:
    what is sent instead of `brief` when the kept conversation is continued (a turn's next message in its chat: the
    conversation has its history already); without it, the brief as new work in the same chat. `browser`: False
    leaves the browser out (a run beside another one, which has the agent's one browser). `skills`: the agent's skills it
    loads only when it needs them (design/skill-loading-plan.md): listed by id and description, read in full through the
    SDK's invoke_skill; the ones it loaded go into `ended` as skills_loaded. `command_guard`: reads each
    terminal command (and the directory it runs in) first; a reason it returns refuses the command (git_guard). `withheld`:
    our tools this run doesn't get, with why (toolbox.offered): what describe_tool and call_tool answer when asked for one.
    `persist_dir` and `persist_key` (a task's): the conversation is saved there as it goes and, when one was saved for the
    key, resumed (what it read, did and thought; tools may be added, not removed): `brief_continued` is then what is sent.
    One that can't be resumed (its tools changed, a newer runtime) is dropped and the run starts afresh (`ended` says
    resumed, or resume_failed with why). Not with `sessions`: a saved conversation is the task's, not a chat's.
    `project_secrets`: the secrets of the run's project (project_secrets.py: name, note, value): in its terminal as
    environment variables (exported when a command names one, its value hidden in the output), their names and notes in
    its prompt, their values masked like `secrets`. `open_secrets`: the secretary alone with the tenant owner, who hands
    her secrets freely: nothing is masked, she may say a value back and keep it in her own memory."""
    import base64

    from openhands.sdk import Agent, AgentContext, Conversation, ImageContent, Message, TextContent

    drop_ai_disclosure()
    cache_prefix_longer()
    keep_outputs_short()
    listed_tools_by_name()
    from openhands.sdk.context.condenser import LLMSummarizingCondenser
    from openhands.sdk.skills import Skill
    ActionEvent, AgentErrorEvent, ConversationErrorEvent, MessageEvent, ObservationEvent = event_types()
    from openhands.sdk.tool import Tool
    from openhands.tools import FileEditorTool, TerminalTool
    from openhands.tools.browser_use import BrowserToolSet

    os.makedirs(workdir, exist_ok=True)
    builtin = {"terminal": TerminalTool.name, "file_editor": FileEditorTool.name, "browser": BrowserToolSet.name}
    allowed = [builtin[name] for name in TOOLSETS[toolset] if name != "browser" or (browser and browser_available())]
    if BrowserToolSet.name in allowed:
        #-- the browser comes with its DevTools: the console, the network requests, JavaScript in the page
        from .devtools import helpers as devtools_helpers

        helpers = [*(helpers or []), *devtools_helpers()]
    #-- the tools listed instead of loaded (our rare ones, the connectors'): their index in the prompt, and the two tools
    #-- that describe and call them; every helper stays callable through the session, loaded or listed
    every_helper = list(helpers or [])
    listed = OnDemand([helper for helper in every_helper if is_on_demand(helper)], connector_tools,
                      [helper for helper in every_helper if not is_on_demand(helper)], withheld)
    if listed:
        system = f"{system}\n\n{listed.index()}"
        helpers = [*(helper for helper in every_helper if not is_on_demand(helper)), *on_demand_helpers(listed, lambda: session)]
    holder: dict = {}
    hidden = [] if open_secrets else [value for value in [*(secrets or []), *(item["value"] for item in project_secrets or [])] if len(value) >= 6]
    if project_secrets or open_secrets:
        from .project_secrets import prompt_note

        system = f"{system}\n\n{prompt_note(project_secrets or [], open_secrets)}"
    ours = [*((f.name, f.description, f.fields, f.optional) for f in finishers), *((h.name, h.description, h.fields, h.optional) for h in helpers or [])]
    on_demand = [[str(s["skillId"]), str(s.get("version") or ""), str(s.get("description") or "")[:SKILL_DESCRIPTION_MAX], str(s.get("instructions") or "")]
                 for s in skills or [] if s.get("instructions")]
    #-- what the conversation is made of: a kept one is continued only when all of it is the same
    signature = hashlib.sha256(json.dumps({
        "provider": [provider.type, provider.base_url], "model": model, "condense": condense_model, "reasoning": reasoning, "tools": allowed,
        "ours": [[name, text, sorted(fields), sorted(optional)] for name, text, fields, optional in ours], "system": system, "workdir": workdir,
        "connectors": connector_tools.signature() if connector_tools else None, "iterations": max_iterations, "skills": on_demand,
    }, sort_keys=True, default=str).encode()).hexdigest()
    uses_browser = BrowserToolSet.name in allowed
    persisted = bool(persist_dir and persist_key)
    session = sessions.claim(session_key, signature, uses_browser) if sessions and not persisted else None
    continued = session is not None
    resumed = False
    if session is None:
        conversation_id = uuid.uuid5(uuid.NAMESPACE_URL, f"agent-fleet:{persist_key}") if persisted else uuid.uuid4()
        session = Session(session_key, signature, workdir, uses_browser, conversation_id)
        session.descriptions = {name: text for name, text, _, _ in ours}
        route(conversation_id, session)
        keys = [_custom_tool(name, fields, optional) for name, _, fields, optional in ours]
        #-- MCP servers (the agent's connectors): when some are read-only, only the tools allowed pass; ours always do
        #-- the agent's own profile (what it signed in to stays signed in), as a person's Chrome
        opened = browser_params() if uses_browser else {}
        session.llm = make_llm(provider, model, "agent", reasoning)
        session.condense_llm = make_llm(provider, condense_model, "condenser", "low")
        agent = Agent(
            llm=session.llm,
            tools=[*[Tool(name=name, params=opened) if name == BrowserToolSet.name else Tool(name=_own_tool(name)) for name in allowed], *[Tool(name=key) for key in keys]],
            agent_context=AgentContext(system_message_suffix=system, skills=[
                Skill(name=skill_id, description=description or None, content=instructions, is_agentskills_format=True, **({"version": version} if version else {}))
                for skill_id, version, description, instructions in on_demand]),
            condenser=LLMSummarizingCondenser(llm=session.condense_llm, max_size=CONDENSE_MAX_EVENTS, max_tokens=CONTEXT_MAX_TOKENS, keep_first=4),
        )

        def open_conversation() -> Any:
            return Conversation(
                agent=agent,
                workspace=workdir,
                max_iteration_per_run=max_iterations,
                visualizer=None,
                delete_on_close=not persisted,
                callbacks=[session.dispatch],
                conversation_id=conversation_id,
                **({"persistence_dir": persist_dir} if persisted else {}),
            )

        saved = saved_conversation(persist_dir, persist_key) if persisted else None
        try:
            session.conversation = open_conversation()
            resumed = bool(saved)
            if resumed and captured is not None:
                captured[:0] = saved_calls(saved)
        except Exception as error:  # noqa: BLE001 - a saved conversation that can't be resumed is dropped, never the work
            if not saved:
                route(conversation_id, None)
                raise
            shutil.rmtree(saved, ignore_errors=True)
            end_note = f"{type(error).__name__}: {str(error)[:200]}"
            session.conversation = open_conversation()
            if ended is not None:
                ended["resume_failed"] = end_note
    conversation, llm, condense_llm, latest = session.conversation, session.llm, session.condense_llm, session.latest
    give_secrets(conversation, project_secrets or [])
    #-- what the agent says and keeps is masked by shape too, but not the secretary's, alone with the tenant owner: her
    #-- reply may say a value back and her memory keep one (what the run records stays masked)
    shapes = not open_secrets

    def kept_hidden(helper: Helper, run: Callable[[dict], str]) -> Callable[[dict], str]:
        """A secret passed on purpose (a token to connect with, a credential to save) is masked from then on: the reply
        and what the run records never carry it."""
        if not helper.unmasked or open_secrets:
            return run

        def call(args: dict) -> str:
            hidden.extend(str(args[key]) for key in helper.unmasked if isinstance(args.get(key), str) and len(args[key]) >= 6 and args[key] not in hidden)
            return run(args)
        return call

    def with_screenshot(helper: Helper) -> Callable[[dict], str]:
        if not helper.screenshot_arg:
            return kept_hidden(helper, lambda args: helper.run(masked_args(args, hidden, helper.unmasked, shapes)))
        arg = helper.screenshot_arg
        return kept_hidden(helper, lambda args: helper.run(masked_args(args if args.get(arg) or not os.path.exists(latest) else {**args, arg: latest}, hidden, helper.unmasked, shapes)))

    session.tools = {
        **{finisher.name: _finisher_run(finisher, holder, hidden, shapes) for finisher in finishers},
        **{helper.name: with_screenshot(helper) for helper in [*(helpers or []), *listed.own.values()]},
    }

    #-- our own protocol tools aren't evidence of the work
    #-- invoke_skill returns a skill's text: instructions to the agent, never evidence
    unrecorded = {finisher.name for finisher in finishers} | {"finish", "think", "invoke_skill", DESCRIBE_TOOL}
    #-- a call_tool call is recorded as the connector tool it called, with that tool's arguments
    called: dict[str, str] = {}
    actions: dict[str, str] = {}

    end: dict = {"steps": 0, "tool_errors": []}
    #-- a kept conversation's models have spent on earlier runs: this run's cost is what it adds
    before = run_cost(provider, llm) + run_cost(provider, condense_llm)
    tokens_before = [tokens_of(llm), tokens_of(condense_llm)]
    calls_before = len(getattr(getattr(llm, "metrics", None), "token_usages", None) or [])
    #-- the tools the run called, by name (a connector tool by its own): what is used, for the cost plan
    called_names: list[str] = []

    def spent() -> float:
        return run_cost(provider, llm) + run_cost(provider, condense_llm) - before

    def check_budget() -> None:
        """The run's spending cap, priced as we price it: the SDK's own cap uses LiteLLM's cost, which prices cache reads
        at full input and stopped runs at a tenth of their budget. Paused from another thread: this may run under the
        conversation's lock, held by a different thread."""
        if not budget_usd or end.get("error_code"):
            return
        cost = spent()
        if cost >= budget_usd:
            end["error_code"], end["error_detail"] = "MaxBudgetReached", f"spent ${cost:.2f} of ${budget_usd:.2f}"
            threading.Thread(target=conversation.pause, daemon=True).start()

    def note_end(event) -> None:
        """How the run is going, for `ended`: steps, the last thing the agent said, errors."""
        if isinstance(event, ActionEvent):
            end["steps"] += 1
            check_budget()
            said = getattr(event.action, "message", None) if event.tool_name == "finish" else None
            if said:
                end["last_message"] = masked(str(said), hidden)[:600]
        elif isinstance(event, MessageEvent) and event.source == "agent":
            text = "".join(getattr(part, "text", "") for part in event.llm_message.content or [])
            if text.strip():
                end["last_message"] = masked(text.strip(), hidden)[:600]
        elif isinstance(event, ConversationErrorEvent):
            end["error_code"], end["error_detail"] = event.code, masked(str(event.detail), hidden)[:1000]
        elif isinstance(event, AgentErrorEvent):
            end["tool_errors"] = [*end["tool_errors"], f"{event.tool_name}: {masked(event.error, hidden)[:500]}"][-5:]

    def keep_screenshot(event) -> None:
        data = getattr(getattr(event, "observation", None), "screenshot_data", None) if isinstance(event, ObservationEvent) else None
        if not data:
            return
        try:
            with open(latest + ".part", "wb") as handle:
                handle.write(base64.b64decode(data))
            os.replace(latest + ".part", latest)
        except (OSError, ValueError):
            pass

    def capture(event) -> None:
        note_end(event)
        keep_screenshot(event)
        if isinstance(event, ActionEvent) and event.action is not None:
            through = event.tool_name == CALL_TOOL and getattr(event.action, "name", None)
            #-- the tools described are named too: the log shows what the run looked for, not only that it looked
            asked = event.tool_name == DESCRIBE_TOOL and getattr(event.action, "names", None)
            asked = [asked] if isinstance(asked, str) else asked or []
            called_names.append(f"{DESCRIBE_TOOL}({', '.join(map(str, asked))})" if asked else str(through or event.tool_name))
        if captured is None:
            return
        if isinstance(event, ActionEvent) and event.action is not None:
            dumped = event.action.model_dump(exclude={"kind"})
            if event.tool_name == CALL_TOOL:
                called[event.id] = str(dumped.get("name") or CALL_TOOL)
                dumped = dumped.get("arguments") if isinstance(dumped.get("arguments"), dict) else {}
            actions[event.id] = describe_input(dumped)
        elif isinstance(event, ObservationEvent) and event.tool_name not in unrecorded:
            observation = event.observation
            #-- the SDK's tools carry their text in content; our helpers (smoke_test...) in message
            output = "".join(getattr(part, "text", "") for part in getattr(observation, "content", None) or []) or str(getattr(observation, "message", "") or "")
            exit_code = getattr(observation, "exit_code", None)
            failed = bool(getattr(observation, "is_error", False)) or (exit_code not in (None, 0))
            tool = called.get(event.action_id, event.tool_name)
            if event.tool_name == CALL_TOOL:
                failed = failed or output.startswith(CALL_FAILED)
            captured.append({"tool": tool, "input": masked(actions.get(event.action_id, ""), hidden), "output": masked(output[-6000:], hidden), "failed": failed})

    session.on_event = capture
    guard_key = _guard_key(workdir)
    if command_guard:
        _command_guards[guard_key] = command_guard
    names = " or ".join(finisher.name for finisher in finishers)
    if (continued or resumed) and brief_continued is not None:
        brief = brief_continued
    elif resumed:
        brief = f"Your work on this task goes on: what you read, did and thought above still holds, and your workspace is as you left it.\n\n{brief}"
    elif continued:
        brief = ("A new piece of work, in the same chat as your work above (what you did and saw there still holds, and your terminal, browser "
                 f"and workspace are as you left them). Only this one counts now:\n\n{brief}")
    else:
        brief = f"Your working folder: {workdir}\n\n{brief}"
    clean = False
    try:
        if images:
            parts = [TextContent(text=brief), *[ImageContent(image_urls=[f"data:{kind};base64,{base64.b64encode(data).decode()}"]) for kind, data in images]]
            conversation.send_message(Message(role="user", content=parts))
        else:
            conversation.send_message(brief)
        with Feed(conversation, incoming) as feed:
            conversation.run()
            #-- a message that arrived as the run was ending: the agent reacts to it before the run is over
            for _ in range(FEED_RERUNS):
                if not feed.close_unless_fed():
                    break
                conversation.run()
        if finishers and "result" not in holder and end.get("error_code") != "MaxBudgetReached":
            if end.get("error_code") == "MaxIterationsReached":
                #-- out of steps: a few more only to hand in what is done, so nothing is lost (design/task-failures-plan.md §2); a
                #-- full run more would go on working and end the same way
                conversation.max_iteration_per_run = WRAP_UP_STEPS
                end["wrap_up"] = True
                conversation.send_message(
                    f"You have used all {max_iterations} of your steps. Stop the work now: start nothing new. Call {names} with what you "
                    "have: for each criterion, what is done with its proof, or what is left, where it stands (a call or file that shows "
                    "it) and what is needed to finish it. Your workspace and this conversation are kept, so the rest can go on from here.")
            else:
                conversation.send_message(f"You stopped without calling {names}. Your work only counts once you call it: do so now, then finish.")
            conversation.run()
        clean = True
    finally:
        _command_guards.pop(guard_key, None)
        cost = spent()
        #-- the tool runner is task work (as its Platform tokens calls are tagged)
        note_spend(provider.type, "task", cost)
        #-- the run's tokens, metered like every other call (its steps resend the whole conversation: mostly cache reads)
        from . import llm as llm_module
        if llm_module.on_usage:
            added = [tuple(after - was for after, was in zip(tokens_of(model), earlier)) for model, earlier in zip((llm, condense_llm), tokens_before)]
            prompt, cache_read, cache_write, completion = (sum(values) for values in zip(*added))
            try:
                parts = prompt_parts(session.conversation.agent, {name for name, *_ in ours}) if session.conversation else {}
                if parts and listed:
                    parts.update(listed_count=len(listed.own) + (len(connector_tools.tools) if connector_tools else 0), listed_index=len(listed.index()))
                if parts and session.conversation:
                    parts["prefix"] = prefix_hash(session.conversation.agent)
                    if first := first_step_cache(llm, calls_before):
                        parts["first_read"], parts["first_write"] = first
                    parts["called"] = called_names
                llm_module.on_usage({"step": f"run:{toolset}", "model": llm.model.split("/", 1)[-1], "input": prompt, "cache_read": cache_read, "cache_write": cache_write,
                                     "output": completion, "cost_usd": cost, "steps": end.get("steps", 0), "parts": parts})
            except Exception:  # noqa: BLE001 - metering never breaks a run
                pass
        status = getattr(conversation.state, "execution_status", None)
        status_text = str(getattr(status, "value", status or ""))
        if ended is not None:
            ended.update(end, status=status_text, cost_usd=round(cost, 4), budget_usd=budget_usd, max_iterations=max_iterations, continued=continued, resumed=resumed,
                         skills_loaded=list(getattr(conversation.state, "invoked_skills", None) or []))
        session.on_event, session.tools = (lambda _: None), {}
        kept = os.path.join(persist_dir, session.conversation_id.hex) if persisted else ""
        if kept and captured is not None and os.path.isdir(kept):
            keep_calls(kept, captured)
        #-- kept for the chat's next piece of work only when it ended well (a paused, stuck or failed one starts afresh)
        if sessions and session_key and clean and not end.get("error_code") and status_text not in ("error", "stuck", "paused"):
            sessions.keep(session)
        else:
            session.close()
    return holder.get("result"), cost
