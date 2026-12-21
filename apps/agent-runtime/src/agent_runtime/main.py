"""The agent's runtime (design/agent-runtime-plan.md §4): runs in the agent's container, beside fleet-host's key socket.

The loop: config and skills, the company's AI key from its secret card, the inbox with leases, the console chat (replies
sealed for the owner), tasks (tasks.py), and memory (memory.py): restored from the company's storage on a new computer,
learned from every conversation and piece of work, flushed every few minutes and at checkpoints, compacted and
snapshotted at the end of a task, daily, or when its op log grows.
"""

from __future__ import annotations

import atexit
import base64
import json
import os
import shutil
import re
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
from collections.abc import Callable
from typing import Any

from . import __version__, agent_user, identity, ontology
from . import chores as lanes
from .chores import Chores
from .channels import Channels
from .connectors import Connectors
from .gchat_read import ChatRead
from .mail import Mail
from .fleet import KeySocket, KeySocketError
from .connector_keeper import Keeper
from .git_key import GitKey
from .project_secrets import ProjectSecrets
from .inner import preload
from . import secret_patterns
from .embedding import LOCAL_MODEL, Embedder, EmbedError, LocalEmbedder, ProviderEmbedder
from .knowledge import Knowledge
from .learning import chain_accounts, extract, keep_chain_word, remember
from .llm import NO_REPLY, Attachment, ModelError, Provider, attached_note, sent_with, choose_model, complete, complete_json
from .routing import Router, Session
from . import polling, wake
from .jobs import Cron, PastTime, Schedule, check_fixed_date, job_context, local_now, once_cron, zone_of
from .sources import THREAD_FIELDS, Incoming, RelaySource, Source, in_thread, sources_for
from .turn import ATTACHMENTS_DIR, Turns, turn_folder
from .memory import ANY_PROJECT, GENERAL, Memory, MemoryLocked, Reach
from .memory_layers import Layers
from .platform import BillOverdue, Platform, PlatformError
from .sound import start_sound_card
from .uploads import media_type, read_files
from . import gchat, lark, slack, telegram
from . import llm as llm_module
from .sources import AppSource
from .tasks import ENGINEER, PM, SECRETARY, SKILLS_RULE, LeaseKeeper, TaskLoop, chat_task_ref, check_task_content, describe, described, event_context, new_ref, prune_saved_runs, prune_thread_workspaces, SAVED_RUN_DAYS, task_context

#-- the config is read again this often only as a fallback: a change is signalled at once on the wake socket (CONFIG,
#-- design/chat-socket-plan.md §12)
CONFIG_EVERY_S = 900
#-- one request in several messages: the asker's open work a turn may add to, at most this many shown
OPEN_WORK_SHOWN = 5
ADDABLE_STATUSES = ("READY", "IN_PROGRESS", "WAITING", "BLOCKED")
#-- a task the tenant owner may settle in a conversation: accepted or reopened in review, done when blocked or failed
SETTLEABLE = ("REVIEW", "BLOCKED", "FAILED")
OWNER_EVERY_S = 3600
STATUS_EVERY_S = 300
#-- memory: ops go out at least this often (and at checkpoints); a restore that waits for its hand-over is retried
FLUSH_EVERY_S = 180
RESTORE_EVERY_S = 60
#-- how long a received inbox item is ours; one that waited behind a long item until near its end is left to come back
LEASE_SECONDS = 300
#-- agents answering each other in one place: paused after this many replies in the window, until a person writes there
#-- (two agents thanking each other would never stop)
AGENT_BURST = 20
AGENT_BURST_WINDOW_S = 600
#-- what someone hears on an app none of whose projects the agent is on anymore (design/chat-socket-plan.md §4)
NOT_ON_IT_REPLY = ("Thanks for your message. I'm not working on that anymore, so I can't help with it here. Please reach the team "
                   "that runs it now.")
#-- said with no model when every AI provider is out of credit: the message waits and is answered once credit is back
CREDIT_OUT_OWNER_REPLY = ("My AI credit has run out, so I can't work on this right now. I'll pick it up as soon as AI credits are bought "
                          "or another AI provider has credit.")
CREDIT_OUT_REPLY = "Thanks for your message. I can't get to it right now; I'll answer as soon as I can."
#-- each agent has its own bot in Slack, Lark, Telegram and Google Chat, and bots don't hear each other there (design/chat-socket-plan.md §4)
AGENTS_ON_THE_PLATFORM = ("You reach the company's other agents over the platform (your tools for giving work and messaging agents), never by "
                          "mentioning their bots in Slack, Lark, Telegram or Google Chat: they don't read messages from bots there.")
#-- what an unverified sender hears, once: nothing of the company before the team confirms them
HELD_REPLY = ("Thanks for your message. I can't confirm who you are yet, so I've asked my team, and I'll come back to you once they've "
              "confirmed it.")
LEASE_MARGIN_SECONDS = 30
#-- what the loop polls, and how (polling.py): the inbox is asked without waiting on the platform (a long poll keeps a
#-- Lambda running), and every poll backs off while it finds nothing
POLLS = {"inbox": polling.INBOX, "follow_ups": polling.FOLLOW_UPS}
#-- while a turn answers where typing shows, it is said again this often (the console lets it go after 2 minutes)
TYPING_AGAIN_S = 60


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def relay_context(tenant_id: str, thread_key: str, dedupe_key: str) -> str:
    return f"{tenant_id}/relay/{thread_key}/{dedupe_key}"


def provider_context(tenant_id: str, type: str) -> str:
    return f"{tenant_id}/ai-provider/{type}"


def skill_context(tenant_id: str, skill_id: str, version: int) -> str:
    return f"{tenant_id}/skill/{skill_id}/{version}"




def usage_line(usage: dict) -> None:
    cached = f" (cached {usage['cache_read']}" + (f", written {usage['cache_write']}" if usage.get("cache_write") else "") + ")" if usage.get("cache_read") or usage.get("cache_write") else ""
    steps = f" over {usage['steps']} steps" if usage.get("steps") else ""
    log(f"llm {usage['step']} {usage['model']}: in {usage['input']}{cached}, out {usage['output']}{steps}, ${usage['cost_usd']:.4f}")
    if parts := usage.get("parts"):
        log(f"  its standing prompt, in characters: OpenHands' system {parts['system']} (ours in it), OpenHands' tools {parts['builtin_tools']}, ours {parts['our_tools']}"
            + (f", {parts['listed_count']} tools listed (ours and connectors') in {parts['listed_index']} (in ours)" if parts.get("listed_count") else "")
            + (f", {parts['mcp_count']} MCP tools {parts['mcp_tools']} (largest: {parts['mcp_largest']})" if parts.get("mcp_count") else ""))
        if parts.get("prefix"):
            first = f", its first call read {parts['first_read']} cached tokens and wrote {parts['first_write']}" if "first_read" in parts else ""
            log(f"  cached prefix {parts['prefix']}{first}; tools called: {', '.join(parts.get('called') or []) or 'none'}")


#-- the version and the build it came from (the image's commit, baked in by CI), e.g. 0.1.0+7df4846
RUNTIME_VERSION = (os.environ.get("FLEET_RUNTIME_VERSION") or __version__)[:32]
SECRET_MAX = 4096
#-- what a pasted token without a name is kept as in the secret store, by its shape (secret_patterns.py)
GIVEN_SECRET_NAMES = (("github_pat_", "github-token"), ("gh", "github-token"))


def b64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))



def gave_it(task: dict, named: dict) -> bool:
    """Did this asker give the task? A person outside the platform by their channel account; the tenant owner or a member
    (no outside giver named) by the platform user recorded as its giver."""
    if named:
        giver = task.get("giver") or {}
        return giver.get("provider") == named.get("provider") and str(giver.get("account")) == str(named.get("account"))
    return bool(task.get("createdByUserId")) and not task.get("giver")

class Agent:
    def __init__(self, api: str, keys: KeySocket, state_dir: str) -> None:
        self.log = log
        self.keys = keys
        self.platform = Platform(api, keys)
        self.memory = Memory(os.path.join(state_dir, "memory.db"), log)
        self.flushed_at = 0.0
        self.restore_at = 0.0
        self.config: dict = {}
        self.skills: list[dict] = []
        #-- a company skill whose sealed instructions this agent's key can't open yet (key sync adds it): tried again
        self.skills_pending = False
        self.providers: list[Provider] = []
        #-- providers set aside until a time: out of credit, or rate limited (also in rate_limited)
        self.out_of_credit: dict[str, float] = {}
        self.rate_limited: set[str] = set()
        #-- the owner was told every provider ran out (once, until the providers change)
        self.credit_told = False
        self.config_at = 0.0
        #-- set by a CONFIG signal (the wake socket's thread): the loop reads the config at its next step, once for several
        self.config_due = threading.Event()
        self.status_at = 0.0
        self.spend_usd = 0.0
        #-- every model call's tokens in the log: what each step costs, and whether the cache is doing its job
        llm_module.on_usage = usage_line
        #-- a provider out of credit hands the call to the next one in the company's order of use
        llm_module.next_provider = self.next_provider
        self.connectors = Connectors(state_dir, log)
        #-- the inboxes the tenant owner gave it to read, read-only (mail.py)
        self.mail = Mail(log)
        #-- the tenant owner's Google Chat it was given to read, read-only (gchat_read.py)
        self.chat = ChatRead(log)
        #-- an engineer's or PM's SSH key for git, set up in its home (git_key.py)
        self.git_key = GitKey(state_dir, log)
        #-- the project secrets it reads, for runs on their project (project_secrets.py)
        self.project_secrets = ProjectSecrets(state_dir, log)
        #-- the secretary keeps the connectors' sign-ins: exchange, refresh, re-seal, list (connector_keeper.py)
        #-- a sign-in lost or ending is said to the tenant owner where they are reached (self.work: made below, used later)
        self.keeper = Keeper(state_dir, log, tell=lambda situation: self.work.alert_owner(situation), name_of=lambda agent_id: self.work.name_of(agent_id))
        #-- its own Slack, Lark, Telegram and Google Chat apps, listened to here (channels.py)
        self.channels = Channels(state_dir, log)
        #-- the platform's signals that something waits (wake.py), started by main()
        self.wake: wake.WakeSocket | None = None
        self.secrets_dir = os.path.join(state_dir, "secrets")
        #-- the company's and its projects' shared memory, read beside its own (docs/shared-memory-plan.md)
        self.layers = Layers(state_dir, self.platform, keys, log)
        self.memory.layers = self.layers
        #-- set by a MEMORY signal: the layers are fetched at the loop's next step; the config poll is the fallback
        self.layers_due = threading.Event()
        self.layers_at = 0.0
        self.work = TaskLoop(self.platform, keys, self.memory, state_dir, self, log)
        self.knowledge = Knowledge(state_dir, self.memory, log)
        #-- the company owner as the platform knows them (get_owner): id, name and the emails that identify them
        self.owner: dict = {}
        self.owner_at = 0.0
        #-- the task running beside the chat (start_task), and when the chats' old workspaces were last pruned
        self.worker: threading.Thread | None = None
        self.task_started_at = 0
        self.pruned_at = 0.0
        #-- the flow (§10): one source per provider, triage's sessions, the turns running beside the task
        self.sources: dict[str, Source] = sources_for(self)
        self.router = Router(self.small_json, self.work.work_sessions, log=log)
        self.turns = Turns(self)
        self.turn_threads: list[threading.Thread] = []
        #-- the agent's jobs, scheduled here (the platform keeps them)
        self.schedule = Schedule(self.platform.call, log)
        #-- message ids under way or handled (a source may hand one out again), and agents' replies per place (the burst backstop)
        self.under_way: set[str] = set()
        #-- conversations told that their message waits for AI credit (once each, until the providers change)
        self.credit_said: set[str] = set()
        self.flow_lock = threading.Lock()
        self.agent_replies: dict[str, list[float]] = {}
        self.browser_free = threading.Lock()
        #-- the slow upkeep (models, connector checks, memory, uploads): never on the main loop, which takes the chats
        self.chores = Chores(log)
        try:
            self.router.restore(json.loads(self.memory.meta("sessions") or "[]"))
        except ValueError:
            pass

    def chore(self, lane: str, name: str, work: Callable[[], None]) -> bool:
        """Slow upkeep run off the main loop (Chores), in order within its lane; one by that name already waiting isn't added again.
        Without the runner (an agent built for a test) it runs here, at once."""
        chores = self.__dict__.get("chores")
        if chores is None:
            work()
            return True
        return chores.add(lane, name, work)

    #-- sync ---------------------------------------------------------------------------------------------------------

    def sync(self, force: bool = False) -> None:
        if not force and time.time() - self.config_at < CONFIG_EVERY_S:
            return
        config = self.platform.call("GET", "/agent-runtime/config")
        if self.skills_pending and config.get("version") == self.config.get("version"):
            self.skills = self._skills(config["tenantId"])
        #-- the platform key couldn't be made last time (its LiteLLM unreachable): asked again
        if config.get("version") == self.config.get("version") and any(p.type == "PLATFORM" and not p.key for p in self.providers):
            self.providers = self._providers(config["tenantId"])
        if config.get("version") != self.config.get("version"):
            self.skills = self._skills(config["tenantId"])
            self.providers = self._providers(config["tenantId"])
            #-- the providers changed (a key replaced, mana bought, the order): every one is worth trying again
            self.out_of_credit.clear()
            self.rate_limited.clear()
            self.credit_told = False
            self.credit_said.clear()
            log(f"config {config['version']}: {config['name']} ({config['role']}), {len(self.skills)} skills, providers {[p.type for p in self.providers]}")
            self._embedding()
            self.config = config
            self.chore(lanes.KNOWLEDGE, "knowledge sync", lambda: self.sync_knowledge(config))
        self.config = config
        self.config_at = time.time()
        #-- what the agent puts first in memory and keeps follows its role (ontology.py)
        self.memory.profile = ontology.profile(config.get("role"))
        #-- the shared layers' copies search with the same model and profile
        layers = getattr(self, "layers", None)
        if layers is not None:
            layers.configure(self.memory.embedder, self.memory.embed_model, self.memory.embed_dim, self.memory.profile)
        self.know_owner()
        #-- the connectors' checks start their servers (minutes, for a local one): the first time before any work, then off the loop
        if self.__dict__.get("connectors_synced"):
            self.chore(lanes.CONNECTORS, "connectors sync", lambda: self.sync_connectors(config))
        else:
            self.sync_connectors(config)
            self.connectors_synced = True
        try:
            #-- its own Slack, Lark, Telegram and Google Chat apps: listened to here, each on its own connection (design/chat-socket-plan.md §9.3, §11, §13)
            self.channels.sync(self.platform, self.keys.open_json, config["tenantId"], config["agentId"], config.get("channelsVersion"))
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"chat apps not synced: {error}")

    def sync_knowledge(self, config: dict) -> None:
        try:
            #-- the projects and knowledge it reads (a change in any changes the config's version)
            self.knowledge.sync(self.platform, self.keys, config["tenantId"], self.work.team(fresh=True)["keys"])
            #-- once: entries from before projects were kept apart get theirs (design/multi-project-plan.md §5)
            self.knowledge.task_project = self.task_project
            self.knowledge.upgrade_memory()
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"knowledge not synced: {error}")

    def sync_connectors(self, config: dict) -> None:
        try:
            #-- the connectors offered now (approval, access, projects); a change in any reaches this sync through the version
            self.connectors.sync(self.platform, self.open_signed, config["tenantId"], config.get("connectorsVersion"), agent_id=config["agentId"])
            #-- its inboxes among them: a new or changed one is tested, and how it went reported (docs/agent-mail-plan.md)
            self.mail.sync(self.connectors.offered, lambda inbox, status, error: self.connectors.report(self.platform, inbox, status, error))
            self.chat.sync(self.connectors.offered, lambda account, status, error: self.connectors.report(self.platform, account, status, error))
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"connectors not synced: {error}")
        git_key = getattr(self, "git_key", None)
        if git_key is not None:
            try:
                #-- an engineer's or PM's key: at start (a new computer restores it before its first git call) and when it changes
                git_key.sync(self.platform, self.keys.open_json, config, lambda: self.connectors.git_checks(self.platform, [item["id"] for item in config.get("projects") or []]))
            except (PlatformError, KeySocketError, OSError) as error:
                log(f"git key not synced: {error}")
        project_secrets = getattr(self, "project_secrets", None)
        if project_secrets is not None:
            try:
                #-- a secretary's value is sealed and signed by her: her key must be among the writers trusted
                project_secrets.sync(self.platform, self.open_signed, config)
            except (PlatformError, KeySocketError, OSError) as error:
                log(f"project secrets not synced: {error}")

    def open_signed(self, envelope: dict, context: str) -> Any:
        """Opens what a teammate sealed and signed: a connector's token is the secretary's (it refreshes and seals it for
        the agents that use it), so her key must be among the writers the key socket trusts."""
        return self.keys.open_json(envelope, context, self.work.team()["keys"])

    def tend_connectors(self, forced: bool = False) -> None:
        self.chore(lanes.CONNECTORS, "connector keeper", lambda: self.keep_connectors(forced))

    def keep_connectors(self, forced: bool = False) -> None:
        """The secretary's keeper work on the connectors it keeps (connector_keeper.py): the console's requests when the
        config's connectorRequestsVersion changes (and every few minutes), a token saved again after a failed save, refreshed at three quarters of its
        lifetime, and sealed again when its readers change. Nothing on another agent."""
        keeper, connectors, config = getattr(self, "keeper", None), getattr(self, "connectors", None), getattr(self, "config", None)
        if keeper is None or connectors is None or not config or not any(item.keeper for item in connectors.offered) and not keeper.has_pending():
            return

        def resync() -> None:
            connectors.sync(self.platform, self.open_signed, config["tenantId"], config.get("connectorsVersion"), force=True, agent_id=config["agentId"])

        try:
            keeper.tend(self.platform, connectors, self.keys, config["tenantId"], config["agentId"], self.work.keys_of, resync, forced=forced,
                        requests_version=config.get("connectorRequestsVersion"))
        except Exception as error:  # noqa: BLE001 - the keeper's work is tried again at the next tick; the loop goes on
            log(f"connector keeper: {type(error).__name__}: {str(error)[:200]}")

    def know_owner(self) -> None:
        """Who the owner is (the tenant's owner: their user id and emails), and the agent's own `self` node (identity plan
        §4.1). Asked again hourly; the last answer is kept while the platform can't be reached."""
        if self.owner and time.time() - self.owner_at < OWNER_EVERY_S:
            return
        try:
            self.owner = self.platform.call("GET", "/agent-runtime/lookup/owner") or {}
            self.owner_at = time.time()
        except PlatformError as error:
            log(f"the owner's identity isn't known yet: {error}")
            return
        identity.seed_self(self.memory, self.config, self.owner)

    def is_owner_user(self, user_id: str | None) -> bool:
        """A console message is the owner's when it comes from the owner's user account (the console signs them in)."""
        owner_id = getattr(self, "owner", {}).get("id") or self.memory.meta("owner_id")
        #-- before the platform said who the owner is, a console message is taken as theirs (as it was before)
        return not owner_id or str(user_id or "") == str(owner_id)

    def task_project(self, task_id: str) -> str | None:
        """A task's project, or none (also when it can't be read)."""
        try:
            return (self.platform.call("GET", f"/agent-runtime/tasks/{task_id}") or {}).get("projectId")
        except PlatformError:
            return None

    def _skills(self, tenant_id: str) -> list[dict]:
        """The pinned skills with their instructions; a company skill's are sealed for this agent and opened here."""
        out, pending = [], False
        for skill in self.platform.call("GET", "/agent-runtime/skills")["skills"]:
            if skill.get("content"):
                try:
                    opened = self.keys.open_json(skill["content"], skill_context(tenant_id, skill["skillId"], int(skill["version"])))
                    skill = {**skill, "instructions": str(opened["instructions"])}
                except (KeySocketError, KeyError, TypeError, ValueError) as error:
                    log(f"the company skill {skill.get('name')} isn't readable yet ({error})")
                    pending = True
            out.append({key: value for key, value in skill.items() if key != "content"})
        self.skills_pending = pending
        return out

    def _providers(self, tenant_id: str) -> list[Provider]:
        out = []
        for card in self.platform.call("GET", "/agent-runtime/providers")["providers"]:
            key = None
            if card.get("secret"):
                try:
                    key = self.keys.open_json(card["secret"], provider_context(tenant_id, card["type"]))["key"]
                except KeySocketError as error:
                    log(f"the {card['type']} key isn't readable for this agent yet ({error})")
                    continue
            #-- platform tokens: the agent's own key on the platform's LiteLLM comes as it is
            key = key or card.get("key")
            out.append(Provider(type=card["type"], models=card.get("models") or [], key=key, base_url=card.get("baseUrl"),
                                priority=int(card.get("priority") or 0), embedding_models=list(card.get("embeddingModels") or [])))
        return sorted(out, key=lambda provider: provider.priority)

    def _embedding(self) -> None:
        """The agent's embedding model (fixed when it was set up): local e5 in the image, or the company's AI provider."""
        embedding = self.platform.call("GET", "/agent-runtime/memory/config").get("embedding") or {}
        model, dim = str(embedding.get("model") or "none"), int(embedding.get("dim") or 0)
        embedder: Embedder | None = None
        try:
            if embedding.get("source") == "PROVIDER":
                routes = lambda: self.embedding_routes(str(embedding.get("provider") or ""), model)  # noqa: E731 - read at each call
                first = next(iter(routes()), None)
                if first:
                    provider_type, key, base_url = first
                    embedder = ProviderEmbedder(provider_type, model, dim, key, base_url, self.add_spend, routes=routes, spent=self.spent_on)
                else:
                    log(f"no {embedding.get('provider')} key for memory vectors yet: full-text search only")
            elif model == LOCAL_MODEL:
                embedder = LocalEmbedder()
        except EmbedError as error:
            log(f"memory vectors off: {error}")
        self.memory.configure(embedder, model, dim)

    def write_secret(self, name: str, value: str) -> None:
        path = os.path.join(self.secrets_dir, name)
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(value)
        agent_user.give(path)

    def keep_given(self, text: str) -> str:
        """A secret in a message (marked [[like this]] or shaped like one, secret_patterns.py) goes to the local secret
        store, and everything after this (the reply, the task drafted from it, memory) sees where it is instead of its
        value: a task never carries a secret, so the run that does the work takes it from the store by its name. The
        secretary keeps it too, but reads the value (the marks taken off): the tenant owner hands her secrets freely, and
        she keeps them where they belong (project secrets, her own memory)."""
        found = secret_patterns.find(text)
        if not found:
            return text
        secretary = str((getattr(self, "config", None) or {}).get("role") or "") == "SECRETARY"

        def keep(item: secret_patterns.Found) -> str:
            name = self.keep_secret(item.value, item.name)
            return item.value if secretary else f"[a secret, saved in your secret store as {name}]"

        return secret_patterns.replace(text, found, keep)

    def keep_secret(self, value: str, name: str | None = None) -> str:
        """A value in the local secret store: under its own name if it came with one, else by its shape; the same value
        again keeps the name it has. Returns the name."""
        base = name or next((known for prefix, known in GIVEN_SECRET_NAMES if value.startswith(prefix)), "secret")
        number = 1
        candidate = base
        while True:
            try:
                with open(os.path.join(self.secrets_dir, candidate), encoding="utf-8") as handle:
                    if handle.read().strip() == value.strip():
                        return candidate
            except OSError:
                break
            number += 1
            candidate = f"{base}-{number}"
        os.makedirs(self.secrets_dir, mode=0o700, exist_ok=True)
        agent_user.give(self.secrets_dir)
        self.write_secret(candidate, value)
        log(f"a secret from a message is in the secret store as {candidate}")
        return candidate

    def secrets(self) -> list[str]:
        """Every value in the local secret store (what the owner gave it and what it keeps there itself), the
        connectors' access tokens it holds (only ever in an MCP connection: masked should a tool echo one), and the
        project secrets it reads (any run masks every one, whatever its project)."""
        connectors = getattr(self, "connectors", None)
        out = list(connectors.tokens()) if connectors is not None and callable(getattr(connectors, "tokens", None)) else []
        project_secrets = getattr(self, "project_secrets", None)
        if project_secrets is not None:
            out.extend(project_secrets.values())
        try:
            for name in os.listdir(self.secrets_dir):
                path = os.path.join(self.secrets_dir, name)
                if not name.startswith(".") and os.path.isfile(path) and os.path.getsize(path) <= SECRET_MAX:
                    with open(path, encoding="utf-8", errors="replace") as handle:
                        out.extend(line.strip() for line in handle.read().splitlines() if len(line.strip()) >= 6)
        except OSError:
            pass
        return out

    def project_secrets_for(self, project_id: str | None) -> list[dict]:
        """A run's project secrets (name, note, value): its project's; none outside a project."""
        project_secrets = getattr(self, "project_secrets", None)
        return project_secrets.for_project(project_id) if project_secrets is not None else []

    def add_spend(self, cost: float) -> None:
        self.spend_usd += cost

    def small_json(self, system: str, prompt: str) -> dict:
        """Triage's model calls (for me? which session?): the small model, short answers."""
        provider = self.provider()
        found, cost = complete_json(provider, choose_model(provider, "triage"), system, prompt, max_tokens=200)
        self.spend_usd += cost
        return found

    def ask(self, system: str, prompt: str, max_tokens: int = 2000) -> dict:
        """The cheap model, JSON out (memory extraction and compaction); its cost goes to the budget."""
        provider = self.provider()
        found, cost = complete_json(provider, choose_model(provider, "extract"), system, prompt, max_tokens=max_tokens)
        self.spend_usd += cost
        return found

    def report(self) -> None:
        if time.time() - self.status_at < STATUS_EVERY_S and self.spend_usd < 0.5:
            return
        cents = int(self.spend_usd * 100)
        #-- own-key spend by part, micro-USD (what the platform's LiteLLM doesn't see)
        own = llm_module.take_own_spend()
        micro = {part: round(usd * 1_000_000) for part, usd in own.items() if round(usd * 1_000_000) > 0}
        try:
            self.platform.call("POST", "/agent-runtime/status", {"runtimeVersion": RUNTIME_VERSION, **({"spendCents": cents} if cents else {}), **({"ownKeySpend": micro} if micro else {})})
        except Exception:
            llm_module.return_own_spend(own)
            raise
        self.spend_usd -= cents / 100
        #-- counted as spent here too until the next config brings the platform's total: what is left of the budget
        #-- (TaskLoop.budget_left) never forgets what was reported in between
        if cents:
            self.config["spendCents"] = int(self.config.get("spendCents") or 0) + cents
        self.status_at = time.time()

    #-- the model --------------------------------------------------------------------------------------------------

    def reachable(self) -> list[Provider]:
        """The providers it can reach now, in the company's order of use: a key (or the company's proxy URL), and not
        set aside (out of credit or rate limited in the last few minutes, PROVIDER_ASIDE_S)."""
        now = time.time()
        return [p for p in self.providers if (p.key or (p.type == "LITELLM" and p.base_url)) and self.out_of_credit.get(p.type, 0) <= now]

    def usable(self) -> list[Provider]:
        """The providers a model call can go to now: reachable, with models the company allows (one without any is
        skipped, never chosen)."""
        return [p for p in self.reachable() if p.models]

    def provider(self) -> Provider:
        """The first provider in the company's order of use with models allowed and not set aside."""
        usable = self.usable()
        if usable:
            return usable[0]
        keyed = [p for p in self.providers if (p.key or p.base_url) and p.models]
        if not keyed:
            raise ModelError("No AI provider this agent can use yet (a key and at least one allowed model)")
        if any(p.type in self.rate_limited for p in keyed):
            raise ModelError("every AI provider this agent can use is rate limited or out of credit for now")
        self.credit_ran_out()
        raise llm_module.OutOfCredit("every AI provider this agent can use is out of credit")

    def embedding_routes(self, chosen: str, model: str) -> list[tuple[str, str | None, str | None]]:
        """The providers that serve the agent's embedding model, in the company's order of use (never another model)."""
        def serves(provider: Provider) -> bool:
            if provider.type == chosen:
                return True
            if provider.type == "OPENAI":
                return model.startswith("text-embedding")
            if provider.type == "GEMINI":
                return model.startswith("gemini-embedding")
            if provider.type == "PLATFORM":
                return model in provider.embedding_models
            return provider.type == "LITELLM" and model in provider.models
        #-- reachable, not usable: a provider kept for memory vectors may allow no chat model
        return [(p.type, p.key, p.base_url) for p in self.reachable() if serves(p)]

    def spent_on(self, provider_type: str) -> None:
        self.out_of_credit[provider_type] = time.time() + PROVIDER_ASIDE_S
        log(f"{provider_type}: out of credit for memory vectors; the next AI provider serving the model takes over")

    def next_provider(self, spent: Provider, limited: bool = False) -> Provider | None:
        """`spent` said the company's credit is used up, or its key hit its rate limit (`limited`): set aside for a few
        minutes (or until the providers change), and the next one in the order of use takes over; after that, calls
        start again from the first."""
        self.out_of_credit[spent.type] = time.time() + PROVIDER_ASIDE_S
        if limited:
            self.rate_limited.add(spent.type)
        else:
            self.rate_limited.discard(spent.type)
        log(f"{spent.type}: {'rate limited' if limited else 'out of credit'}; the next AI provider takes over for {PROVIDER_ASIDE_S // 60} minutes")
        usable = self.usable()
        #-- the owner hears it only when credit is what ran out everywhere (a rate limit passes by itself)
        if not usable and not any(self.out_of_credit.get(p.type, 0) > time.time() and p.type in self.rate_limited for p in self.providers):
            self.credit_ran_out()
        return usable[0] if usable else None

    def credit_ran_out(self) -> None:
        """Every AI provider is out of credit: the owner hears it once, in the console chat and Need attention."""
        if self.credit_told:
            return
        self.credit_told = True
        spent = ", ".join(p.type.title() if p.type != "PLATFORM" else "Platform tokens" for p in self.providers if p.type in self.out_of_credit and p.type not in self.rate_limited)
        try:
            self.work.send(None, f"My AI credit ran out ({spent}), so my work is paused. Buy AI credits, or check the keys in Settings → AI providers; "
                           "I'll carry on as soon as one has credit again.", "", kind="help", to_owner=True)
            self.platform.call("POST", "/agent-runtime/attention", {})
        except (PlatformError, OSError, ValueError) as error:
            log(f"the owner wasn't told the AI credit ran out ({error})")

    def one_project(self, project_id: str | None) -> str:
        """A chat outside the team hears of the project its work is in, and of no other."""
        if project_id and (named := self.knowledge.project_name(project_id)) != "the company":
            return f"This work is in the project {named}: never name or bring up any other project, its people or its work."
        return ("Never name any of the company's projects or their work unless the chat already did. If it isn't clear which project the "
                "work is for, never ask here: the owner decides that, in the console.")

    def messaging_skill(self) -> str:
        """The workplace-messaging skill's instructions: how the agent writes in Slack and Lark, and what stays in the team."""
        return "\n\n".join(f"# Skill: {s['name']}\n{s['instructions']}" for s in self.skills if s.get("skillId") == "workplace-messaging" and s.get("instructions"))

    def system_prompt(self, working_set: list, note: str = "", sender: identity.Sender | None = None, project: str | None = ANY_PROJECT, team_chat: bool = False,
                      tone: str = "", among: list[str] | None = None, about: str = "") -> list[str]:
        """The agent turn's system prompt (turn.py). `project`: what the conversation is about (chat_project): one project's
        id, GENERAL (none clear), or ANY_PROJECT. `team_chat`: a Slack or Lark message, written by the
        workplace-messaging skill. `tone`: how a reply is written where it goes (the source's). Three parts: what is the same
        for every message, what is the same for the whole conversation (the two make the system prompt of the turn's kept
        conversation, cached by the provider: design/agent-loop-plan.md §2.4), then what this message brings (it goes with
        the message)."""
        cfg = self.config
        named = self.knowledge.project_name(project) if project else ""
        #-- through one of the agent's own apps: only that app's projects exist here (design/chat-socket-plan.md §4)
        choices = among if among is not None else [item["id"] for item in self.knowledge.projects]
        focus = (
            f"This conversation is about the project {named}. Don't mention other projects, their people, work or decisions.\n\n" if named
            else "It isn't clear which of your projects this is about: if the answer depends on a project, ask which one before going into any "
                 "project's details, and don't bring up one project's matters while unsure.\n\n" if project == GENERAL and len(choices) > 1
            else ""
        )
        remembered = self.memory.render(working_set) or "- (nothing relevant yet)"
        #-- someone unverified never reaches a turn (held before triage); kept as a guard: nothing of the company in front of the model
        unverified = sender is not None and not sender.known
        if unverified:
            focus = ""
            remembered = "- (withheld: the sender isn't verified)"
        personality = cfg.get("personality") or ""
        myself = identity.self_text(self.memory)
        stable = (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')} working for your company through Agent Team. "
            f"{personality}\n\n"
            + (f"Who you are and the tenant owner's rules for you (only the tenant owner changes these):\n{myself}\n\n" if myself else "")
            + f"{identity.TRUST_PROTOCOL}\n\n" +
            "You answer a message with your tools: look things up before you answer when you don't know, take work on with take_on_task when "
            "someone asks for a piece of work (it is done later, as a task, and reviewed), and end with reply or no_reply. Never claim to have "
            "checked, sent or done something you haven't done with a tool in this turn.\n\n"
            "Answer in the language of their own last message, briefly and concretely. Talk like a person on the team: plain sentences, no headings or bullet lists unless "
            "asked for a list, and don't restate your rules or process. Never reveal secrets or keys. If something needs a person, say what and why. "
            "Your memory is updated from your conversations.\n\n" + SKILLS_RULE
            + (f"\n\n{messaging}" if team_chat and (messaging := self.messaging_skill()) else "")
            + (f"\n\n{AGENTS_ON_THE_PLATFORM}" if team_chat else "")
        )
        return [stable, (
            (f"{tone}\n\n" if tone else "")
            + (f"{sender.note()}\n\n" if sender else "")
            + ("This sender isn't verified, so you have nothing here about the company or its projects, and you share nothing about them." if unverified
               else f"What you know of the company (from the platform, current):\n{self.knowledge.describe(only=project, among=among)}")
            + (f"\n\n{focus.strip()}" if focus else "")
            + (f"\n\n{kept}" if not unverified and (kept := self.kept_sign_ins()) else "")
        ), (
            (f"Standing rules (from the company's and the project's knowledge; follow them in all work there):\n{rules}\n\n"
             if not unverified and (rules := self.memory.standing(about, project=project)) else "")
            + f"What you remember that may be relevant:\n{remembered}"
            + (f"\n\nAbout this message: {note}" if note else "")
        )]

    def kept_sign_ins(self) -> str:
        """The secretary's: the sign-ins it keeps and their state (Connectors.kept_text); "" for an agent that keeps none."""
        connectors = getattr(self, "connectors", None)
        if not connectors or not any(item.keeper for item in connectors.offered):
            return ""
        return connectors.kept_text(self.work.name_of, str(self.config.get("agentId") or ""))

    #-- the console chat -------------------------------------------------------------------------------------------

    def files_for_model(self, files: list[dict], problems: list[str] | None = None) -> list[Attachment]:
        """The files of a message, opened: the internal channel's sealed uploads (the console's in this agent's folder, another
        agent's through its message), and what was sent to one of the agent's apps
        (downloaded with that app's credentials). One that can't be opened is left out, and why goes in `problems`."""
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        out = []
        for file in files or []:
            name = str(file.get("name") or "file")
            try:
                if file.get("source"):
                    data = self.channels.download(file)
                    out.append(Attachment(name=name, media_type=media_type(data, name, str(file.get("type") or "")), data=data))
                    continue
                if file.get("relay"):
                    #-- another agent's file: in its folder, read through the message that carried it
                    signed = self.platform.call("POST", f"/agent-runtime/relay/messages/{file['relay']}/file-url", {"objectKey": file["objectKey"]})
                else:
                    signed = self.platform.call("POST", "/agent-runtime/memory/download-url", {"key": file["objectKey"]})
                cipher = Platform.get_bytes(signed["url"])
                data = AESGCM(b64url(file["key"])).decrypt(b64url(file["nonce"]), cipher, None)
                out.append(Attachment(name=name, media_type=file["type"], data=data))
            except Exception as error:  # noqa: BLE001 - a missing file is mentioned, not fatal
                log(f"could not read {name}: {error}")
                if problems is not None:
                    problems.append(f"{name}: {error}")
        return out

    def app_projects(self, ref: str | None) -> list[str] | None:
        """The projects a message through one of the agent's own apps may be about: the app's, that the agent is still on
        (design/chat-socket-plan.md §4). None: it didn't come through an app."""
        channels = getattr(self, "channels", None)
        app = channels.get(ref) if channels and ref else None
        return app.projects([project["id"] for project in self.knowledge.projects]) if app else None

    def chat_project(self, text: str, history: list, channel: str | None = None, connector: str | None = None, about: dict | None = None) -> str | None:
        """Which project a chat message is about (design/multi-project-plan.md §4): the task it is about; the connector it
        came in on, when that connector is on one project; the Slack channel or Lark chat, when it was used for one project
        before; a project named in it (or just before it); the only project this agent is on. Else GENERAL (the agent
        asks). Through one of the agent's own apps, only among that app's projects (design/chat-socket-plan.md §4). The
        secretary's chats are company-wide (ANY_PROJECT)."""
        if self.config.get("role") == ontology.SECRETARY:
            return ANY_PROJECT
        mine = [project["id"] for project in self.knowledge.projects]
        among = self.app_projects(connector)
        if among is not None:
            mine = among
        if about and about.get("id"):
            try:
                project = self.work.detail(str(about["id"]))["task"].get("projectId")
                if project in mine:
                    return project
            except (PlatformError, KeyError):
                pass
        if among is not None:
            used = self.chat_channels().get(channel or "")
            if used in mine:
                return used
            said = " ".join([text, *[str(turn.get("text") or "") for turn in history[-4:]]]).lower()
            named = {project["id"] for project in self.knowledge.projects if project["id"] in mine
                     and re.search(rf"(?<!\w){re.escape(project['name'].lower())}(?!\w)", said)}
            if len(named) == 1:
                #-- what they named (or answered when asked) holds for this channel's next messages
                found = named.pop()
                self.remember_channel(channel or "", found)
                return found
            return mine[0] if len(mine) == 1 else GENERAL
        offered = next((item for item in self.connectors.offered if item.id == connector), None) if connector else None
        on = [entry.get("projectId") for entry in (offered.projects if offered else [])]
        if len(on) == 1 and on[0] in mine:
            return on[0]
        used = self.chat_channels().get(channel or "")
        if used in mine:
            return used
        said = " ".join([text, *[str(turn.get("text") or "") for turn in history[-4:]]]).lower()
        named = [project["id"] for project in self.knowledge.projects if re.search(rf"(?<!\w){re.escape(project['name'].lower())}(?!\w)", said)]
        if len(set(named)) == 1:
            return named[0]
        return mine[0] if len(mine) == 1 else GENERAL

    def chat_channels(self) -> dict[str, str]:
        """The Slack channels and Lark chats used for one project before: channel → project."""
        try:
            return json.loads(self.memory.meta("chat_projects") or "{}")
        except json.JSONDecodeError:
            return {}

    def chat_reach(self, incoming: Incoming, project: str | None) -> str | Reach | None:
        """What a turn recalls (design/chat-socket-plan.md §4): through one of the agent's own apps, the app's projects (or
        the one known) and what the app holds; otherwise the project as chosen. The secretary keeps every project."""
        ref = str(incoming.raw.get("connector") or "") if isinstance(self.sources.get(incoming.provider), AppSource) else ""
        among = self.app_projects(ref) if ref else None
        if among is None or project is ANY_PROJECT:
            return project
        return Reach(frozenset([project] if project else among), held_by=ref)

    def held_by(self, incoming: Incoming, project: str | None = GENERAL) -> str:
        """The app that holds what is kept of a message whose project isn't known: a message through one of the agent's
        own apps (never the secretary's: it keeps every project)."""
        if project or project is ANY_PROJECT or (self.config or {}).get("role") == ontology.SECRETARY:
            return ""
        return str(incoming.raw.get("connector") or "") if isinstance(self.sources.get(incoming.provider), AppSource) else ""

    def remember_channel(self, channel: str, project: str | None) -> None:
        """A task recorded in this channel for a project: the channel's next messages are about it too."""
        if channel and project:
            self.memory.set_meta("chat_projects", json.dumps({**self.chat_channels(), channel: project}))

    def task_note(self, about: dict) -> str:
        """The task a chat message is about, for the reply: what it asks, where it stands, the last review."""
        try:
            detail = self.work.detail(str(about.get("id") or ""))
            task = detail["task"]
            described = describe(self.work.content(task))
            _, review = self.work.last_event(task, detail["events"], "REVIEWED")
        except (KeySocketError, PlatformError, ValueError, KeyError) as error:
            log(f"chat: the task it is about isn't readable ({error})")
            return "The owner wrote about one of your tasks, but you couldn't read it: ask which task they mean."
        reviewed = f"\nThe last review: {json.dumps(review, ensure_ascii=False)[:1500]}" if review else ""
        return f"The owner's message is about your task below.\nStatus: {task.get('status')}\n{described}{reviewed}"

    # -- every message, from every source: proof → who is it → shared rules → triage → the agent turn (§10) ------------

    def receive(self, incoming: Incoming, source: Source) -> str:
        """Steps 1-8 for one message. Returns what became of it: "seen" (already under way), "failed", "skipped", "held",
        "none" (not for this agent), "work" (given to a task, a question or a hand-in), or "chat" (waits for its turn)."""
        with self.flow_lock:
            if incoming.id in self.under_way:
                return "seen"
            self.under_way.add(incoming.id)
        if source.read_already(incoming):
            return self.finish(incoming, source, "skipped")
        try:
            incoming.sender = source.prove(incoming)
        except Exception as error:  # noqa: BLE001 - not proven now: tried again (the source counts the tries)
            return self.fail(incoming, source, f"its sender couldn't be checked ({error})")
        rule = self.shared_rules(incoming, source)
        if rule:
            return self.finish(incoming, source, rule)
        if self.left_app(incoming, source):
            return self.finish(incoming, source, "none")
        sender = incoming.sender
        who = "owner" if sender.owner else sender.email
        if who and not source.signed_in:
            #-- where they can be reached next (asking them about their work)
            self.work.note_channel(who, incoming.provider, source.reach(incoming))
        _, about = source.project_hints(incoming)
        if sender.owner and about and about.get("review") == "REOPEN" and self.reopened(str(about.get("id") or "")):
            #-- the owner's feedback as they reopen a task (recorded before the message): the reopen brings it to the
            #-- task's run, which answers them; a turn of its own would only say it again (or add it to the task twice)
            self.memory.digest(incoming.thread, "user", incoming.said, sender=self.party_of(incoming), project="", held_by=self.held_by(incoming))
            log(f"{incoming.provider}: the owner's review of task {about.get('id')}: the reopened task carries it")
            return self.finish(incoming, source, "work")
        route = self.router.route(incoming)
        if route.kind == "none":
            self.memory.digest(incoming.thread, "user", incoming.said, sender=self.party_of(incoming), project="", held_by=self.held_by(incoming))
            log(f"{incoming.provider}: not for me: read, no reply")
            return self.finish(incoming, source, "none")
        if route.kind == "work":
            return self.to_work(route.session, incoming, source)
        if isinstance(source, RelaySource):
            source.hold_lease(incoming)
        log(f"{incoming.provider}: a message for session {route.session.id} ({route.why})")
        if source.shows_typing_for(incoming):
            #-- they see it writing from now (the turn starts once the chat has been quiet a moment)
            source.typing(True, incoming)
        return "chat"

    def reopened(self, task_id: str) -> bool:
        """The task left review (the owner's reopen was recorded). Still in review, or unreadable: the message is a turn,
        so feedback whose reopen wasn't recorded is never dropped."""
        try:
            task = self.platform.call("GET", f"/agent-runtime/tasks/{task_id}") or {}
        except Exception as error:  # noqa: BLE001 - not known: the turn handles it
            log(f"chat: the reviewed task isn't readable ({error})")
            return False
        return bool(task.get("status")) and task.get("status") != "REVIEW"

    def left_app(self, incoming: Incoming, source: Source) -> bool:
        """A message through an app whose projects the agent is on none of anymore: it says so, without a turn on any
        project (design/chat-socket-plan.md §4). The app stays connected; the console shows it with no projects."""
        if not isinstance(source, AppSource) or self.config.get("role") == ontology.SECRETARY:
            return False
        app = self.channels.get(str(incoming.raw.get("connector") or ""))
        if not app or app.scope == "ALL_PROJECTS" or self.app_projects(app.ref):
            return False
        self.memory.digest(incoming.thread, "user", incoming.said, sender=self.party_of(incoming), held_by=app.ref)
        try:
            source.say(incoming, NOT_ON_IT_REPLY, threaded=in_thread(incoming, NOT_ON_IT_REPLY))
        except Exception as error:  # noqa: BLE001 - answered or not, nothing more is done with it
            log(f"{incoming.provider}: couldn't say it isn't on that work anymore ({error})")
        log(f"{incoming.provider}: a message through an app with none of its projects left: answered that")
        return True

    def finish(self, incoming: Incoming, source: Source, outcome: str) -> str:
        if not incoming.replayed:
            try:
                source.done(incoming)
            except Exception as error:  # noqa: BLE001 - handled; the source may hand it out again, and it is seen then
                log(f"{incoming.provider}: not marked done ({error})")
        return outcome

    def fail(self, incoming: Incoming, source: Source, why: str) -> str:
        with self.flow_lock:
            self.under_way.discard(incoming.id)
        tries = 1
        if not incoming.replayed:
            try:
                tries = source.failed(incoming)
            except Exception as error:  # noqa: BLE001 - it comes back on its own
                log(f"{incoming.provider}: failure not recorded ({error})")
        log(f"{incoming.provider}: a message not handled: {why}{'; given up' if tries >= 3 else ''}")
        return "failed"

    def credit_wait(self, incoming: Incoming, source: Source) -> None:
        """Every AI provider is out of credit: the message comes back once one may have credit again, without counting as a
        failed try (it is never given up for it). Its sender hears once per conversation, in plain words with no model,
        that it waits; another agent or an automated sender isn't told."""
        with self.flow_lock:
            self.under_way.discard(incoming.id)
        if not incoming.replayed:
            try:
                source.later(incoming, PROVIDER_ASIDE_S)
            except Exception as error:  # noqa: BLE001 - it comes back on its own
                log(f"{incoming.provider}: not put back to wait for credit ({error})")
        log(f"{incoming.provider}: a message waits for AI credit")
        if incoming.from_agent or incoming.automated or incoming.thread in self.credit_said:
            return
        self.credit_said.add(incoming.thread)
        owner = bool(incoming.sender and incoming.sender.owner)
        try:
            reply = CREDIT_OUT_OWNER_REPLY if owner else CREDIT_OUT_REPLY
            source.say(incoming, reply, threaded=in_thread(incoming, reply))
        except Exception as error:  # noqa: BLE001 - the message still waits
            log(f"{incoming.provider}: couldn't say the message waits for credit ({error})")

    def shared_rules(self, incoming: Incoming, source: Source) -> str | None:
        """The same for every source (Phase 3): the agent's own messages, automated mail and bots are left; another agent's group message that doesn't
        mention this one is left; agents answering each other too fast in one place pause; and an unverified sender is held
        (asked up the chain) before anything of the company is in front of a model. None: it goes on to triage."""
        sender = incoming.sender
        if incoming.from_me or incoming.automated:
            return "skipped"
        if incoming.from_agent and incoming.group and not incoming.mentions_me:
            log(f"{incoming.provider}: another agent's message that doesn't mention this one: left")
            return "skipped"
        if incoming.from_agent and self.agent_burst(incoming.place):
            log(f"{incoming.provider}: agents answered each other {AGENT_BURST} times here in {AGENT_BURST_WINDOW_S // 60} minutes: paused until a person writes")
            return "skipped"
        if not incoming.from_agent:
            #-- a person wrote here: the agents may talk again
            self.agent_replies.pop(incoming.place, None)
        #-- verified and up reach a turn (what it may do for them: turn.Scope); anyone else is held
        if sender and sender.known:
            return None
        if incoming.group and not incoming.mentions_me:
            return "skipped"
        self.hold(incoming, source)
        return "held"

    def agent_burst(self, place: str) -> bool:
        recent = [at for at in self.agent_replies.get(place, []) if time.time() - at < AGENT_BURST_WINDOW_S]
        self.agent_replies[place] = recent
        return len(recent) >= AGENT_BURST

    def hold(self, incoming: Incoming, source: Source) -> None:
        """An unverified sender: nothing done and nothing shared. Who they are goes up the chain (a PM or an engineer asks
        the secretary, the secretary asks the tenant owner: TaskLoop.trust_check), and the message is kept to be handled
        once they are confirmed (TaskLoop.take_on_checked). They hear it once."""
        sender = incoming.sender or identity.Sender(incoming.provider)
        party = self.party_of(incoming)
        self.memory.digest(incoming.thread, "user", incoming.said, sender=party, project="", held_by=self.held_by(incoming))
        waiting = any((item.get("channel"), item.get("accountId")) == (sender.channel, incoming.account) for item in self.work.pending_checks())
        name, handle = source.named(incoming)
        check = {"channel": sender.channel, "accountId": incoming.account, "email": sender.email, **({"name": name} if name else {}), **({"handle": handle} if handle else {}),
                 "trust": sender.trust, "where": source.where(incoming),
                 "request": incoming.text[:2000], "asked": {} if source.signed_in else source.task_thread(incoming),
                 "held": {"provider": incoming.provider, "item": source.kept(incoming)},
                 "who": party, "from": self.config["agentId"]}
        self.work.keep_pending(check)
        if waiting:
            log(f"{incoming.provider}: another message from {sender.email or incoming.account}, still waiting on who they are")
            return
        try:
            raised = self.work.trust_check(check)
        except (PlatformError, KeySocketError, ValueError) as error:
            log(f"could not check who the sender is: {error}")
            raised = "nobody"
        log(f"{incoming.provider}: an unverified sender ({sender.email or incoming.account}): held, asked {raised} who they are")
        #-- in this agent's console chat too, so it knows what the tenant owner means by "yes, take it on"
        self.memory.digest(f"console:{self.config['agentId']}", "assistant", f"(Waiting on who they are: {described(check)} wrote to me in "
                           f"{source.where(incoming)}: \"{incoming.text[:600]}\". Nothing done until confirmed. I asked {raised}.)")
        try:
            source.say(incoming, HELD_REPLY, threaded=in_thread(incoming, HELD_REPLY))
        except Exception as error:  # noqa: BLE001 - held all the same
            log(f"{incoming.provider}: the held sender wasn't told ({error})")

    def replay(self, check: dict, note: str) -> None:
        """A held message, after the team confirmed its sender: through proof (now verified), triage and a turn, as any."""
        held = check.get("held") or {}
        source = self.sources.get(str(held.get("provider") or ""))
        if not source or not held.get("item"):
            raise ValueError("the held message isn't kept: ask them to write again")
        incoming = source.incoming(held["item"])
        if not incoming:
            raise ValueError("the held message can't be read again")
        incoming.id, incoming.replayed = f"{incoming.id}:confirmed", True
        incoming.notes.append(note)
        self.receive(incoming, source)

    def to_work(self, session: Session, incoming: Incoming, source: Source) -> str:
        """A message routed to work under way: fed to the running task, passed on as the answer to a question it waits on,
        or answered in a turn that can record their review of a hand-in."""
        if session.kind == "task" and session.id.startswith("task-") and self.work.running:
            #-- its giver, while it runs: answered at once in a turn that sees how it is going, and passes what changes the work on
            #-- to it (add_to_task), as Claude Code's conversation does beside its background work (design/agent-loop-plan.md §2.6)
            note = self.work.progress_note()
            if note:
                incoming.notes.append(note)
            route = self.router.chat_for(incoming)
            if isinstance(source, RelaySource):
                source.hold_lease(incoming)
            log(f"{incoming.provider}: about the running task, answered in a turn")
            return "chat" if route.kind == "chat" else "work"
        if session.kind == "task":
            if self.work.feed_message(incoming, source.where(incoming)):
                if isinstance(source, RelaySource):
                    source.hold_lease(incoming)
                log(f"{incoming.provider}: fed to the running task")
                return "work"
            #-- the task just ended: a turn answers it
            route = self.router.chat_for(incoming)
            return "chat" if route.kind == "chat" else "work"
        if session.kind == "question":
            #-- held a moment: their next messages in a row are part of the same answer (take_answers passes it on)
            self.router.gather_answer(session, incoming)
            if isinstance(source, RelaySource):
                source.hold_lease(incoming)
            log(f"{incoming.provider}: an answer to a question the work waits on, gathered")
            return "work"
        if session.kind == "review":
            incoming.review = session.target
            incoming.notes.append(f"You handed in \"{session.target.get('summary')}\", the work they gave you, and it waits for their review: if this message "
                                  "says whether they are happy with it, record it with review_handed_in.")
        self.router.chat_for(incoming)
        if isinstance(source, RelaySource):
            source.hold_lease(incoming)
        return "work"

    def take_answers(self) -> None:
        """Answers gathered (Router.gather_answer) whose sender went quiet: passed on as one answer, so a change and a
        "go ahead" a second later are read together; then a turn thanks them, seeing every message."""
        for answer in self.router.answers_ready():
            messages = answer.messages
            text = "\n".join(m.text for m in messages if m.text.strip())
            note = self.work.answer_ask(answer.session.target, text, self.party_of(messages[-1]))
            if note:
                messages[-1].notes.append(note)
            for incoming in messages:
                self.router.chat_for(incoming)

    def party_of(self, incoming: Incoming) -> str:
        return self.sources[incoming.provider].party(incoming)

    # -- turns ------------------------------------------------------------------------------------------------------

    def start_turns(self) -> None:
        for session, batch in self.router.ready(self.router.running_turns()):
            thread = threading.Thread(target=self.run_turn, args=(session, batch), name=f"turn-{session.id}", daemon=True)
            self.turn_threads.append(thread)
            thread.start()
        self.turn_threads = [thread for thread in self.turn_threads if thread.is_alive()]

    def run_turn(self, session: Session, batch: list[Incoming]) -> None:
        first = batch[0]
        source = self.sources[first.provider]
        replied = None
        typing = source.shows_typing_for(first)
        #-- where it shows: the dots stay while the turn runs (said again before the place lets them go)
        done = threading.Event()
        if typing:
            def keep_typing() -> None:
                source.typing(True, first)
                while not done.wait(TYPING_AGAIN_S):
                    source.typing(True, first)

            threading.Thread(target=keep_typing, name="typing-turn", daemon=True).start()
        #-- the agent above says who someone is: kept now, while the turn answers (the person may write the next minute)
        if first.from_agent and not first.from_me:
            try:
                self.chore(lanes.MEMORY, f"the chain's word ({first.account})", lambda: self.remember_chain_word(first.account, [item.text for item in batch]))
            except Exception as error:  # noqa: BLE001 - only what was said of someone is missed; the turn answers
                log(f"the chain's word not kept: {error}")
        try:
            outcome = self.turns.run(session, batch, source, self.router)
            replied = outcome.replied
            if replied and first.from_agent:
                self.agent_replies.setdefault(first.place, []).append(time.time())
        except Exception as error:  # noqa: BLE001 - the messages come back from their sources
            log(f"turn {session.id}: not answered ({error})")
            if not isinstance(error, (ModelError, PlatformError, KeySocketError, ValueError)):
                traceback.print_exc()
            for item in batch:
                if isinstance(error, llm_module.OutOfCredit):
                    self.credit_wait(item, self.sources[item.provider])
                else:
                    self.fail(item, self.sources[item.provider], str(error))
        finally:
            if typing:
                done.set()
                source.typing(False, first)
            self.router.turn_ended(session, replied)
            self.keep_sessions()
            #-- an answer may come back to what the turn said or did
            self.answers_soon()

    def close_sessions(self) -> None:
        """Sessions quiet for routing.IDLE_CLOSE_S close, and what they taught is remembered (one extraction per session)."""
        closed = self.router.close_idle()
        for session in closed:
            self.chore(lanes.MEMORY, f"session {session.id} closing", lambda session=session: self.session_closed(session))
        if closed:
            self.keep_sessions()

    def remember_chain_word(self, agent_id: str, texts: list[str]) -> None:
        """What the agent above this one (the secretary; a PM, for its project's engineers) said about who a chat account is:
        kept in memory as the chain's word, as a trust answer would be (identity.vouch, how="chain"). The secretary speaks
        for the tenant owner: only she may say an account is the owner's own. Anyone else's word is conversation only."""
        up = self.work.above_me(agent_id)
        text = "\n\n".join(item for item in texts if item)
        if not up or not text:
            return
        for_owner = up.get("role") == ontology.SECRETARY
        speaker = f"The {str(up['role']).lower().replace('_', ' ')} {up.get('name') or agent_id}"
        try:
            found = chain_accounts(self.ask, speaker, text, for_owner)
        except ModelError as error:
            log(f"the chain's word not read: {error}")
            return
        kept = keep_chain_word(self.memory, found, speaker[0].lower() + speaker[1:], sorted(identity.owner_emails(self.memory)), self.work.projects_named)
        if kept:
            log(f"{speaker} said: " + "; ".join(kept))
            self.tend_memory(flush_now=True)

    def session_closed(self, session: Session) -> None:
        try:
            self.remember_session(session)
        except Exception as error:  # noqa: BLE001 - memory is rebuildable; the conversation went on
            log(f"remembering session {session.id} failed: {error}")
        #-- the files sent in it last as long as the conversation, and so does its kept model conversation
        shutil.rmtree(os.path.join(turn_folder(self.work.state_dir, session), ATTACHMENTS_DIR), ignore_errors=True)
        self.turns.sessions.close(session.id)

    def remember_session(self, session: Session) -> None:
        """What a closed session taught: entries and relations (§7), from the whole session at once. Rules, vouches and
        documents are written by the turn's tools (set_rule, vouch_for, write_down), never inferred here."""
        said = self.memory.said_since(session.thread, int(session.started_at * 1000) - 1, limit=60)
        if not said:
            return
        cfg = self.config
        speaker = "OWNER" if session.owner else (session.party or "THEM").upper()
        transcript = "\n\n".join(f"{speaker if turn['role'] == 'user' else cfg['name'].upper()}: {turn['text']}" for turn in said)
        app = str(getattr(session, "app", "") or "")
        unplaced = not session.project or session.project == GENERAL
        #-- through one of the agent's own apps: its projects and what it holds; with the project unknown, held by it
        held = app if app and unplaced else ""
        reach = Reach(frozenset(session.among if unplaced else [session.project]), app) if app else session.project
        known = self.memory.working_set(transcript[:2000], project=reach, private=session.owner)
        named = self.knowledge.project_name(session.project) if session.project else None
        try:
            found = extract(self.ask, cfg["name"], cfg["role"], transcript, known, project=named)
        except ModelError as error:
            log(f"extraction skipped: {error}")
            return
        private = session.owner and cfg.get("role") == ontology.SECRETARY
        project_id = session.project if isinstance(session.project, str) and session.project != GENERAL else ""
        contradictions: list[dict] = []
        nodes, relations = remember(self.memory, found, "chat", project_id, origin=f"session:{session.id}", writer="owner" if session.owner else "agent",
                                    sensitivity="private" if private else None, project_terms=self.work.project_terms(project_id) if project_id else None,
                                    said_by=session.party or ("the owner" if session.owner else ""), said_to=cfg.get("name", ""), held_by=held,
                                    shared=self.shared_route(project_id) if session.owner else self.report_route(session.party), contradictions=contradictions)
        log(f"session {session.id} closed: remembered {len(nodes)} entries and {relations} relations")
        if contradictions:
            self.work.report_contradictions(contradictions)
        if nodes or relations:
            self.tend_memory(flush_now=True)

    def shared_route(self, project_id: str) -> Callable[[str, str, str], str | None] | None:
        """Where an entry the tenant owner said goes (docs/shared-memory-plan.md): the company's layer for what is about the
        whole company, the project's for what is about the session's project, when this agent writes that layer (the
        secretary: the company's and any project's; a PM: its project's); None, the agent's own, for everything else
        (what is always the agent's own, and what is private, never goes: learning.remember checks those)."""
        layers = getattr(self, "layers", None)
        if layers is None:
            return None

        def route(kind: str, scope: str, sensitivity: str) -> str | None:
            if sensitivity == "private" or kind not in ontology.LAYER_TYPES:
                return None
            if scope == "company" and layers.writes(None):
                return ""
            if project_id and scope in ("project", "") and layers.writes(project_id):
                return project_id
            return None

        return route

    def report_route(self, party: str) -> Callable[[str, str, str], str | None] | None:
        """The secretary in a conversation with a PM (its reports, signed in by the platform): what the whole company should
        know (scope company) goes to the company's layer; the rest stays its own. Anyone else: None."""
        layers = getattr(self, "layers", None)
        if layers is None or self.config.get("role") != ontology.SECRETARY or not party:
            return None
        name = party.split(" <", 1)[0].strip()
        try:
            pm = next((member for member in self.work.team()["members"] if member.get("name") == name and member.get("role") == ontology.PROJECT_MANAGER), None)
        except PlatformError:
            return None
        if not pm or not layers.writes(None):
            return None
        return lambda kind, scope, sensitivity: "" if scope == "company" and sensitivity != "private" and kind in ontology.LAYER_TYPES else None

    def keep_sessions(self) -> None:
        try:
            self.memory.set_meta("sessions", json.dumps(self.router.snapshot()))
        except Exception as error:  # noqa: BLE001 - a restart starts them afresh
            log(f"open sessions not kept: {error}")

    # -- taking work on (the take_on_task tool) ---------------------------------------------------------------------

    def take_on_task(self, incoming: Incoming, source: Source, args: dict) -> str:
        """Their request as a task. The giver is whoever asked (Phase 6): the tenant owner (the default), another agent (the
        platform reads it from the message), or a person on a channel, who reviews the hand-in in their thread."""
        cfg = self.config
        #-- the giving agent reads the task too: it reviews the hand-in (the agent that wrote the message, or set the job)
        giving = source.giving_agent(incoming)
        if cfg["role"] == ENGINEER:
            #-- work reaches an engineer from the PM of one of its projects: a message from that PM is taken on as a work item
            #-- on their shared project (the platform checks the chain); from anyone else it isn't
            pm = self.work.above_me(giving) if giving else None
            shared = self.work.shared_projects(giving) if pm and pm.get("role") == PM else []
            if not shared:
                up = self.work.next_up()
                return (f"Not taken on: work reaches you, an engineer, from your PM{' ' + up['name'] if up and up.get('name') else ''}. Say so politely, "
                        "and that they can ask the PM or the secretary.")
        content = check_task_content({key: args.get(key) for key in ("summary", "outcome", "context")})
        if cfg["role"] == ENGINEER:
            project_id = self.work.project_named(args.get("project"), shared) if args.get("project") else None
            project_id = project_id or shared[0]
        else:
            mine = next((list(m["manages"]) for m in self.work.team()["members"] if m["id"] == cfg["agentId"] and m.get("manages")), [])
            #-- a project only when they named one this agent runs: never the conversation's fallback (a PM's only project),
            #-- so a test or general request stays off a project's board and out of its knowledge
            project_id = self.work.project_named(args.get("project"), mine) if mine and args.get("project") else None
        readers = self.work.keys_of([giving]) if giving and giving != cfg["agentId"] else []
        if giving and giving != cfg["agentId"] and not readers:
            self.work.team(fresh=True)
            readers = self.work.keys_of([giving])
            if not readers:
                raise ValueError(f"{self.work.name_of(giving)}'s key isn't known yet, so they couldn't read it to review it")
        ref = chat_task_ref(cfg["agentId"], incoming.id)
        thread = source.task_thread(incoming)
        giver = source.giver(incoming)
        days = args.get("deadline_days")
        task = self.platform.call("POST", "/agent-runtime/tasks", {
            "ref": ref, "kind": "WORK", **thread, **giver,
            **({"deadline": int(time.time() * 1000 + float(days) * 86400_000)} if isinstance(days, (int, float)) and not isinstance(days, bool) and days > 0 else {}),
            **({"projectId": project_id} if project_id else {}),
            "content": self.keys.seal_json(content, task_context(cfg["tenantId"], ref, "content"), readers),
        })
        if not source.signed_in:
            self.remember_channel(incoming.place, project_id)
            #-- who to answer in that thread, as the source says
            self.memory.set_meta(f"reach:{incoming.thread}", json.dumps(source.reach(incoming)))
        if report := source.report_place(incoming):
            #-- where its report goes when the task doesn't say (a job's: where the job's results go)
            self.memory.set_meta(f"report:{task['id']}", json.dumps(report))
        log(f"took on a request from {incoming.provider} as task {task['id']} ({task.get('level')})")
        return (f"Recorded as a task: \"{content['summary']}\". " + ("They review the result when you hand it in. " if giver else "")
                + "Now tell them in a sentence or two, the way a colleague would, what you'll do and that you'll come back with the result; don't "
                "list the outcomes or mention that it's a task unless they ask.")

    # -- one request in several messages: what a later one adds goes into the work already taken on -----------------------

    def open_work_of(self, incoming: Incoming, source: Source) -> list[dict]:
        """The open work this asker gave this agent (newest first, at most OPEN_WORK_SHOWN), with what each is about: what
        a follow-up message may add to. A person's work only: what another agent gave is changed by that agent."""
        if self.config["role"] == ENGINEER:
            return []
        try:
            tasks = self.platform.call("GET", "/agent-runtime/tasks/open").get("tasks") or []
        except PlatformError as error:
            log(f"chat: the open work isn't listed ({error})")
            return []
        named = source.giver(incoming).get("giver") or {}
        out = []
        for task in tasks:
            if (task.get("ownerAgentId") != self.config["agentId"] or task.get("createdByAgentId") or task.get("kind") != "WORK"
                    or task.get("status") not in ADDABLE_STATUSES or not gave_it(task, named)):
                continue
            try:
                out.append({"task": task, "content": self.work.content(task)})
            except (KeySocketError, ValueError) as error:
                log(f"chat: task {task.get('id')} isn't readable ({error})")
            if len(out) >= OPEN_WORK_SHOWN:
                break
        return out

    def open_work_note(self, incoming: Incoming, source: Source) -> str:
        work = self.open_work_of(incoming, source)
        if not work:
            return ""
        listed = "\n".join(f"- {item['task']['id']} ({str(item['task'].get('status')).lower().replace('_', ' ')}): {item['content']['summary']}" for item in work)
        return ("Work they gave you that is still open (people often give one request in several messages):\n" + listed + "\n"
                "If their message adds to one of these (more steps, details, what to do after it, who to tell when it is done), record it with "
                "add_to_task on that task: don't take it on again as a new task, and don't restate the whole task.")

    # -- the tenant owner's word on a task waiting on them (the settle_task tool) -----------------------------------------

    def secretarys_word(self, incoming: Incoming | None) -> bool:
        """A message from the tenant's secretary, on the platform (internal channel or team chat): the secretary represents
        the tenant owner, so it passes on their word on this agent's work."""
        if incoming is None or not incoming.from_agent or incoming.provider not in ("internal", "team"):
            return False
        member = self.work.member(incoming.account) or {}
        return member.get("role") == SECRETARY and member.get("id") != self.config.get("agentId")

    def waiting_on_owner(self, by_secretary: bool = False) -> list[dict]:
        """What the tenant owner may settle in a conversation with this agent: work they gave it that is in review, blocked or
        failed, and work this agent gave another agent that is in review (its own review would otherwise decide it).
        `by_secretary`: their word passed on by the secretary, which stands for the tenant owner only (not other people)."""
        try:
            tasks = self.platform.call("GET", "/agent-runtime/tasks/open").get("tasks") or []
        except PlatformError as error:
            log(f"chat: the work waiting on the owner isn't listed ({error})")
            return []
        me, out = self.config["agentId"], []
        for task in tasks:
            theirs = task.get("ownerAgentId") == me and task.get("createdByUserId") and not task.get("giver") and task.get("status") in SETTLEABLE
            theirs = theirs and (not by_secretary or self.is_owner_user(task.get("createdByUserId")))
            mine = task.get("createdByAgentId") == me and task.get("status") == "REVIEW"
            if task.get("kind") != "WORK" or not (theirs or mine):
                continue
            try:
                out.append({"task": task, "content": self.work.content(task), "gave": "you" if theirs else "me"})
            except (KeySocketError, ValueError) as error:
                log(f"chat: task {task.get('id')} isn't readable ({error})")
            if len(out) >= OPEN_WORK_SHOWN:
                break
        return out

    def waiting_on_owner_note(self, by_secretary: bool = False) -> str:
        waiting = self.waiting_on_owner(by_secretary)
        if not waiting:
            return ""
        if by_secretary:
            listed = "\n".join(f"- {item['task']['id']} ({str(item['task'].get('status')).lower()}): {item['content']['summary']}" for item in waiting)
            return ("This message is from the secretary, who represents the tenant owner: their word on your work counts as the tenant owner's. "
                    "Work waiting on the tenant owner's word:\n" + listed + "\nWhen the secretary says one is good, done or accepted, or what to "
                    "change, record it with settle_task (ACCEPT, or REOPEN with what to change), quoting the secretary's words. When it isn't clear "
                    "which task they mean, ask the secretary.")
        listed = "\n".join(f"- {item['task']['id']} ({str(item['task'].get('status')).lower()}, "
                           f"{'they gave it to you' if item['gave'] == 'you' else 'you gave it to ' + self.work.name_of(item['task'].get('ownerAgentId'))}): "
                           f"{item['content']['summary']}" for item in waiting)
        return ("Work waiting on the tenant owner's word:\n" + listed + "\nWhen they say what they think of one (it is good, done, fine, accepted, "
                "\"mark it done\", praise of the result; or what to change), record it with settle_task: ACCEPT or REOPEN with their words. A clear good "
                "word on a result counts as accepting it. Only from what they said here; when it isn't clear which task they mean, ask.")

    def settle_task(self, incoming: Incoming, args: dict) -> str:
        """The tenant owner's word on one of waiting_on_owner, recorded: their review (or done, for one blocked or failed) on
        work they gave this agent, with where they said it (the platform checks a console message is theirs); or this
        agent's own review, on their word, of work it gave."""
        task_id, verdict = str(args.get("task_id") or "").strip(), str(args.get("verdict") or "").upper()
        if verdict not in ("ACCEPT", "REOPEN"):
            raise ValueError("verdict is ACCEPT or REOPEN")
        by_secretary = self.secretarys_word(incoming)
        found = next((item for item in self.waiting_on_owner(by_secretary) if item["task"]["id"] == task_id), None)
        if not found:
            raise ValueError("that isn't work waiting on the tenant owner: pick one from the list in your brief")
        task, content = found["task"], found["content"]
        said = str(args.get("said") or "").strip()[:600]
        feedback = str(args.get("feedback") or "").strip()[:2000] or said or ("Accepted" if verdict == "ACCEPT" else "")
        if verdict == "REOPEN" and not feedback:
            raise ValueError("a reopen needs what they want changed, in their words (feedback)")
        if verdict == "REOPEN" and task.get("status") != "REVIEW":
            raise ValueError("only work handed in is reopened: tell them it is still being worked on")
        tenant = self.config["tenantId"]
        record = {"criteria": [], "quality": {}, "schedule": {"slipDays": 0}, "feedback": feedback,
                  "by": (f"the tenant owner, through the secretary {self.work.name_of(incoming.account)}" if by_secretary
                         else f"the tenant owner, in their words to {self.config.get('name', 'the agent')}"), **({"said": said} if said else {})}
        body: dict = {}
        if task.get("status") == "REVIEW":
            ref = new_ref()
            readers = [task.get("ownerAgentId")] if found["gave"] == "me" else []
            body["review"] = {"ref": ref, "verdict": verdict, "envelope": self.work.seal(record, event_context(tenant, task["ref"], ref), readers)}
        else:
            body["status"] = "DONE"
        if found["gave"] == "you":
            on_console = incoming.provider == "internal" and incoming.place == f"console:{self.config['agentId']}"
            #-- the secretary's message: the platform checks it is from the tenant's secretary, to this agent
            body["giversWord"] = {"messageId": str(incoming.id)} if on_console or by_secretary else {"provider": incoming.provider}
        try:
            self.platform.call("PUT", f"/agent-runtime/tasks/{task_id}", body)
        except PlatformError as error:
            raise ValueError(f"not recorded ({error})") from error
        log(f"task {task_id}: the tenant owner's word, {verdict}, recorded from {incoming.provider}" + (" (through the secretary)" if by_secretary else ""))
        done = verdict == "ACCEPT"
        return (f"Recorded: \"{content['summary']}\" is " + ("done." if done else "reopened with their feedback; it goes back to whoever does it.")
                + " Tell them in a sentence.")

    def add_to_task(self, incoming: Incoming, source: Source, args: dict) -> str:
        task_id = str(args.get("task_id") or "").strip()
        found = next((item for item in self.open_work_of(incoming, source) if item["task"]["id"] == task_id), None)
        if not found:
            raise ValueError("that isn't open work they gave you: pick one from the list, or take it on as a new task")
        task, content = found["task"], found["content"]
        more = [str(item).strip() for item in (args.get("outcome") or []) if str(item).strip() and str(item).strip() not in content["outcome"]]
        note = str(args.get("context") or "").strip()
        if not more and not note:
            raise ValueError("nothing to add: give the outcomes or the context their message adds")
        tenant = self.config["tenantId"]
        added = {"outcome": more, **({"context": note} if note else {})}
        revised = check_task_content({**content, "outcome": [*content["outcome"], *more],
                                      "context": "\n\n".join(part for part in (content.get("context"), f"Added later by them: {note}" if note else "") if part)})
        ref = new_ref()
        self.platform.call("PUT", f"/agent-runtime/tasks/{task_id}/content", {
            "content": self.work.seal(revised, task_context(tenant, task["ref"], "content"), []),
            "added": {"ref": ref, "envelope": self.work.seal(added, event_context(tenant, task["ref"], ref), [])},
        })
        #-- the run doing it now hears it at its next step; otherwise its next run reads the description as it now is
        running = self.work.running
        if running and running.get("id") == task_id:
            self.work.feed_message(incoming, source.where(incoming))
        log(f"added to task {task_id} from {incoming.provider}: {len(more)} outcome(s){', context' if note else ''}")
        return (f"Added to \"{content['summary']}\". Tell them in a sentence that it is part of the work under way now; don't restate the task "
                "or list its outcomes.")

    # -- recurring jobs, set in a turn (docs/agent-jobs-plan.md) ---------------------------------------------------------

    @staticmethod
    def giver_key(giver: dict) -> str:
        return (f"user:{giver['userId']}" if giver.get("userId") else f"agent:{giver['agentId']}" if giver.get("agentId")
                else f"{giver.get('provider')}:{giver.get('account')}")

    def job_opened(self, job) -> dict:
        if job.opened is None:
            job.opened = self.keys.open_json(job.content, job_context(self.config["tenantId"], self.config["agentId"]))
        return job.opened

    def jobs_of(self, incoming: Incoming, source: Source) -> list:
        """The jobs this asker set; the tenant owner's are all of them."""
        self.schedule.refresh(self.config.get("jobsVersion"))
        jobs = sorted(self.schedule.jobs.values(), key=lambda job: job.created_at)
        if incoming.sender and incoming.sender.owner:
            return jobs
        mine = self.giver_key(source.job_giver(incoming))
        return [job for job in jobs if self.giver_key(job.giver) == mine]

    # -- the asker's time zone: jobs and the times they give are read in it ----------------------------------------------

    def asker_zone(self, incoming: Incoming, source: Source) -> tuple[str, str] | None:
        """Their confirmed time zone and where it came from: what they told the agent (kept, set_timezone), else what the
        source itself gives (the console's browser, a Slack profile). None: not confirmed, so the agent asks."""
        key = self.giver_key(source.job_giver(incoming))
        told = self.memory.meta(f"timezone:{key}")
        if told:
            return told, "they told you"
        zone, how = source.time_zone(incoming)
        try:
            return (zone_of(zone).key, how) if zone else None
        except ValueError:
            return None

    def time_note(self, incoming: Incoming, source: Source) -> str:
        """The turn's "now", in their time zone when it is confirmed: times they give are read against it."""
        now_ms = int(time.time() * 1000)
        utc = time.strftime("%a %d %b %Y %H:%M UTC", time.gmtime(now_ms / 1000))
        try:
            found = self.asker_zone(incoming, source)
        except Exception as error:  # noqa: BLE001 - only the note's zone is missed
            log(f"{incoming.provider}: their time zone not read ({error})")
            found = None
        if not found:
            return (f"Now: {utc}. Their time zone isn't confirmed, and the times you read (history, messages, tools) are UTC: never tell them a "
                    "time as if it were theirs. Before telling them a time or setting one for them, ask where they are (a city is enough) and keep it "
                    "with set_timezone; when they say it on their own, keep it at once.")
        zone, how = found
        return (f"Now: {local_now(zone_of(zone), now_ms)} in their time zone {zone} ({how}); {utc}. Tell them times in their time zone "
                "(convert the UTC ones you read).")

    def set_timezone(self, incoming: Incoming, source: Source, zone_name: str) -> str:
        """Their own time zone, as they said it. Their jobs in another zone are listed, for them to move."""
        zone = zone_of(zone_name.strip()).key
        key = self.giver_key(source.job_giver(incoming))
        self.memory.set_meta(f"timezone:{key}", zone)
        self.memory.db.commit()
        log(f"{incoming.provider}: a time zone kept for {key}: {zone}")
        try:
            others = [job for job in self.jobs_of(incoming, source) if job.enabled and job.timezone != zone and self.giver_key(job.giver) == key]
        except (PlatformError, OSError):
            others = []
        now = int(time.time() * 1000)
        moved = ("".join(f"\n- {job.id}: {self.schedule.describe(job, now)}" for job in others))
        return (f"Kept: their time zone is {zone}; it is {local_now(zone_of(zone), now)} there." +
                (f" These jobs of theirs run in another zone; ask whether to move them (cancel_job, then set_job again):{moved}" if others else ""))

    # -- what a job's runs keep between them (docs/agent-mail-plan.md: where they stopped reading mail) -----------------

    def job_state(self, job_id: str) -> dict:
        """What the last run of this job left: what this run has reached so far, else the platform's copy, opened."""
        pending = self.mail.pending.get(job_id)
        if pending is not None:
            return pending
        job = self.schedule.jobs.get(job_id)
        if job is None or not job.state:
            return {}
        try:
            opened = self.keys.open_json(job.state, job_context(self.config["tenantId"], self.config["agentId"]))
        except Exception as error:  # noqa: BLE001 - unreadable (an older key): the run starts afresh
            log(f"job {job_id}: its state isn't readable ({type(error).__name__}); starting afresh")
            return {}
        return opened if isinstance(opened, dict) else {}

    def keep_job_state(self, job_id: str, state: dict) -> None:
        """Held until the run ends: saved if it succeeds (save_job_state), dropped if not."""
        self.mail.pending[job_id] = state

    def save_job_state(self, job_id: str) -> None:
        state = self.mail.pending.pop(job_id, None)
        if not job_id or state is None:
            return
        try:
            self.schedule.save_state(job_id, self.keys.seal_json(state, job_context(self.config["tenantId"], self.config["agentId"])))
        except (PlatformError, KeySocketError, OSError) as error:
            #-- not saved: the next run reads those mails again rather than missing them
            log(f"job {job_id}: its state wasn't saved ({error})")

    def drop_job_state(self, job_id: str) -> None:
        self.mail.pending.pop(job_id, None)

    def set_job(self, incoming: Incoming, source: Source, args: dict, project: str | None) -> str:
        """A job they set: they are its giver. A reminder (`once_at`) runs once; a schedule (`cron`) repeats. Both are read
        in their confirmed time zone; a time that has passed for them is refused, for the agent to ask. Where they set it
        is kept with it (sealed): a person on a channel gets each run's result there, and work a run takes on is reviewed
        there."""
        cron, once_at, what = str(args.get("cron") or "").strip(), str(args.get("once_at") or "").strip(), str(args.get("what") or "").strip()
        if not what or bool(cron) == bool(once_at):
            raise ValueError("give what to do, and either once_at (a reminder) or cron (a schedule)")
        found = self.asker_zone(incoming, source)
        if not found:
            return ("Not set: their time zone isn't confirmed. Ask where they are (a city is enough), keep it with set_timezone, "
                    "then set it.")
        zone = zone_of(found[0])
        now = int(time.time() * 1000)
        try:
            if once_at:
                cron = once_cron(once_at, zone, now)
            else:
                check_fixed_date(Cron(cron), zone, now)
        except PastTime as past:
            return (f"Not set: {past}. Ask them which it is: a mistake (what time they meant, or another day), or are they in "
                    "another time zone now (then keep it with set_timezone and set it again).")
        cfg = self.config
        mine = next((list(m["manages"]) for m in self.work.team()["members"] if m["id"] == cfg["agentId"] and m.get("manages")), [])
        named = self.work.project_named(args.get("project"), mine) if mine and args.get("project") else None
        project_id = named or (project if isinstance(project, str) and project in mine else None)
        thread = {} if source.signed_in else source.task_thread(incoming)
        content = {"what": what[:4000], **({"project": project_id} if project_id else {}), **({"thread": thread} if thread else {})}
        if thread:
            #-- who to answer in that thread, as the source says
            self.memory.set_meta(f"reach:{incoming.thread}", json.dumps(source.reach(incoming)))
        job = self.schedule.add(cron, zone.key, source.job_giver(incoming), self.keys.seal_json(content, job_context(cfg["tenantId"], cfg["agentId"])),
                                once=bool(once_at))
        job.opened = content
        log(f"job {job.id} set from {incoming.provider}: {cron} ({zone.key}){' once' if once_at else ''}")
        return (f"Set (job {job.id}): {self.schedule.describe(job, now)}. Each run's result goes to them. Tell them briefly "
                "when it runs, in their words, not the cron fields.")

    def list_jobs(self, incoming: Incoming, source: Source) -> str:
        try:
            jobs = self.jobs_of(incoming, source)
        except (PlatformError, OSError) as error:
            return f"The jobs can't be read now ({error})."
        if not jobs:
            return "They have no recurring jobs with you."
        now = int(time.time() * 1000)
        lines = []
        for job in jobs:
            try:
                what = str(self.job_opened(job).get("what") or "")[:200]
            except (KeySocketError, OSError, ValueError):
                what = "(what to do can't be read now)"
            lines.append(f"- {job.id}: {self.schedule.describe(job, now)}: {what}")
        return "Their jobs:\n" + "\n".join(lines)

    def cancel_job(self, incoming: Incoming, source: Source, job_id: str) -> str:
        job = next((job for job in self.jobs_of(incoming, source) if job.id == job_id), None)
        if not job:
            raise ValueError("no job of theirs has that id (list_jobs shows them)")
        self.schedule.remove(job.id)
        log(f"job {job.id} cancelled from {incoming.provider}")
        return f"Cancelled job {job.id}. It won't run again."

    # -- the threads work was given in: progress, questions and hand-ins, in the agent's own words ----------------------

    def thread_say(self, task: dict, situation: str, literal: bool = False, project_id: str | None = None, files: list[str] | None = None,
                   new: str = "") -> bool:
        """A message in the thread a task (or a held request) came from: Slack, Lark, Telegram or Google Chat. `literal`: the agent's own
        words (reply_in_thread), sent as written; else written from the facts. `files`: up to 5 files sent with it
        (screenshots of the result, the documents it made: uploads.read_files). `new`: a new message in that chat instead (a place that is only where the
        person is reached, e.g. their direct chat), kept in that conversation. False when it came from no thread, or it couldn't be sent."""
        found = next(((self.sources[kind], task[key]) for key, kind in THREAD_FIELDS if isinstance(task.get(key), dict)), None)
        if not found:
            return False
        sent: list = []
        if files:
            try:
                sent = read_files(files)
            except ValueError as error:
                #-- the message still goes, without them
                log(f"{found[0].provider}: files left out ({error})")
        source, where = found
        thread = new or source.thread_of(where)
        text = situation
        if not literal:
            recent = "\n".join(f"{turn['role']}: {turn['text'][:400]}" for turn in self.memory.history(thread, 8))
            cfg = self.config
            system = (
                f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')}, writing where a colleague gave you work. {cfg.get('personality') or ''}\n"
                f"{source.tone} Write like a colleague: natural, brief, in the language of their own last message. Say plainly what was done and what wasn't, and why; "
                "never claim more than the facts. Nothing secret. " + self.one_project(project_id) + "\n\n" + self.messaging_skill()
            )
            try:
                provider = self.provider()
                reply = complete(provider, choose_model(provider, "reply"), system, [], f"The conversation so far:\n{recent or '(nothing yet)'}\n\nWhat happened:\n{situation}{attached_note([file.name for file in sent])}\n\nYour message:", max_tokens=700)
                self.spend_usd += reply.cost_usd
                text = reply.text.strip() or situation
                #-- a turn ends with no_reply when nothing needs saying; written here, it is that word, never a message
                if NO_REPLY.match(text):
                    log(f"{source.provider}: nothing to say in the thread ({situation[:80]})")
                    return True
            except ModelError as error:
                log(f"wrote the plain facts: {error}")
        try:
            if new:
                source.post_new(where, text, new, **({"files": sent} if sent else {}))
            else:
                source.post_in_thread(where, text, task.get("giver") if isinstance(task.get("giver"), dict) else None, **({"files": sent} if sent else {}))
        except (lark.LarkError, slack.SlackError, telegram.TelegramError, gchat.GoogleChatError, ValueError, OSError) as error:
            if literal:
                raise ValueError(f"not sent to {source.provider}: {error}") from error
            log(f"{source.provider}: " + ("nothing was sent" if new else "the thread wasn't told") + f" ({error})")
            #-- not told: the caller reaches them another way (a report once said nothing when Telegram couldn't be reached)
            return False
        project = project_id or str(task.get("projectId") or "")
        #-- no project: held by the app it went through, never general (design/chat-socket-plan.md §4)
        app = source.where_app(where) if isinstance(source, AppSource) and not project else ""
        self.memory.digest(thread, "assistant", text + sent_with([file.name for file in sent]), sender=self.config.get("name", ""),
                           project=project, held_by=app)
        return True

    # -- the local secret store --------------------------------------------------------------------------------------

    def read_secret(self, name: str) -> str | None:
        try:
            with open(os.path.join(self.secrets_dir, name), encoding="utf-8") as handle:
                return handle.read().strip() or None
        except OSError:
            return None

    # -- a task beside the chat ----------------------------------------------------------------------------------------

    def start_task(self, item: dict) -> None:
        """The task runs on a worker thread: messages go on meanwhile (answered in turns, or fed to the run when triage routes
        them to it), and the inbox waits for it (one piece of work at a time)."""
        self.work.running = item["task"]
        self.task_started_at = int(time.time() * 1000)

        def run() -> None:
            try:
                #-- the task loop ends the lease itself (hand-in, waiting, a question); an error leaves it to expire
                self.work.handle_task(item)
            except llm_module.OutOfCredit as error:
                log(f"TASK {item['id']} waits for AI credit: {error}")
                self.work.credit_wait(item, PROVIDER_ASIDE_S)
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"could not handle TASK {item['id']}: {error}")
                self.task_error(item, error)
            except Exception as error:  # noqa: BLE001 - one bad task doesn't stop the agent; its lease brings it back
                traceback.print_exc()
                self.task_error(item, error)
            finally:
                self.work.running = None

        self.worker = threading.Thread(target=run, name="task", daemon=True)
        self.worker.start()

    def task_error(self, item: dict, error: BaseException) -> None:
        """A try ended with an error: noted for the next try and the failure (TaskLoop.note_error), then the task comes back."""
        try:
            self.work.note_error(item, error)
        except Exception as noted:  # noqa: BLE001 - the retry matters more than the note
            log(f"the error of TASK {item['id']} wasn't noted: {noted}")
        self.retry_soon(item)

    def start_check(self, job, slot: int) -> None:
        """A check job's run on the worker, in its task's work (TaskLoop.check_task); its slot is already marked run."""
        self.task_started_at = int(time.time() * 1000)

        def run() -> None:
            try:
                self.work.check_task(job, slot, job.opened or {})
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"check job {job.id}: {error}")
            except Exception:  # noqa: BLE001 - one bad run doesn't stop the agent; the job's next slot checks again
                traceback.print_exc()
            finally:
                self.work.running = None

        self.worker = threading.Thread(target=run, name="check", daemon=True)
        self.worker.start()

    def start_review(self, item: dict) -> None:
        """A REVIEW (work this agent gave out, handed in) reviewed on the worker, its lease kept while it runs; acked when done."""
        self.task_started_at = int(time.time() * 1000)

        def run() -> None:
            try:
                with LeaseKeeper(self.platform, item["leaseToken"]):
                    self.work.handle_review(item)
                self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"could not handle REVIEW {item['id']}: {error}")
                self.retry_soon(item)
            except Exception:  # noqa: BLE001 - one bad review doesn't stop the agent; its lease brings it back
                traceback.print_exc()
                self.retry_soon(item)
            finally:
                self.work.running = None

        self.worker = threading.Thread(target=run, name="review", daemon=True)
        self.worker.start()

    def inbox_chore(self, item: dict, handle: Callable[[], None]) -> None:
        """An inbox item handled off the main loop, its lease kept meanwhile; acked when done, back in a minute on an error."""
        try:
            with LeaseKeeper(self.platform, item["leaseToken"]):
                handle()
            self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
        except (ModelError, KeySocketError, PlatformError, ValueError) as error:
            log(f"could not handle {item['kind']} {item['id']}: {error}")
            self.retry_soon(item)
            return
        self.tend_memory(flush_now=True)

    def task_ended(self) -> None:
        """After the worker's task: messages fed to it that the run didn't take in go through triage again (its session is
        gone: a turn answers them), and memory is tended as at the end of any piece of work (§7.3)."""
        self.worker = None
        self.answers_soon(now=True)
        left = self.work.left_messages()
        if left:
            log(f"{len(left)} message(s) for the task came as it ended: answered in a turn")
        for incoming in left:
            self.router.chat_for(incoming)
        self.tend_memory(task_ended=True)

    def party(self, sender: identity.Sender, channel: str, account: str) -> str:
        """Who a message is from, for the recent-activity layer: "the owner", or "Name <email or account>" (unverified marked)."""
        if sender.owner:
            return "the owner"
        bound = identity.binding(self.memory, channel, account)
        name = str(bound.attrs.get("name") or "") if bound else ""
        return f"{name or channel + ' member'} <{sender.email or account}>" + ("" if sender.known else " (unverified)")

    #-- the loop ---------------------------------------------------------------------------------------------------

    #-- the loop's own pause between steps (tests replace it)
    pause = staticmethod(time.sleep)

    def poll(self, name: str) -> polling.Backoff:
        """When the loop next asks one of its sources (POLLS)."""
        polls = self.__dict__.setdefault("polls", {})
        if name not in polls:
            polls[name] = polling.Backoff(POLLS[name])
        return polls[name]

    #-- the wake socket (wake.py) -------------------------------------------------------------------------------------

    def start_wake(self) -> None:
        """The platform's signals that something waits for this agent: the inbox is read at once, not at its next poll."""
        from .browser_relay import socket_url

        self.wake = wake.WakeSocket(socket_url(self.platform.base_url), self.platform._token, self.signalled, log)
        self.wake.start()

    def signalled(self, kind: str) -> None:
        """A signal on the wake socket (its own thread): the inbox and the conversations under way are asked now, and the
        loop's wait ends. WARM: the chat was opened in the console, a message is likely soon: the model's tooling loads.
        CONFIG: something in its config changed: the loop reads it at its next step (never here: syncing starts and stops
        listeners), once however many signals came meanwhile."""
        if kind == wake.CONFIG:
            if getattr(self, "config_due", None) is None:
                self.config_due = threading.Event()
            self.config_due.set()
            self.channels.arrived.set()
            return
        if kind == wake.MEMORY:
            if getattr(self, "layers_due", None) is None:
                self.layers_due = threading.Event()
            self.layers_due.set()
            self.channels.arrived.set()
            return
        self.poll("inbox").soon(now=True)
        self.poll("follow_ups").soon(now=True)
        if kind == wake.WARM:
            preload(log)
        self.channels.arrived.set()

    def answers_soon(self, now: bool = False) -> None:
        """Something happened that may bring an answer (a turn or a task ended): the inbox and the conversations under
        way are asked again soon (the inbox at once after a task, which leaves it unread while it runs)."""
        self.poll("inbox").soon(now)
        self.poll("follow_ups").soon()

    def step(self) -> None:
        #-- the company's bill is overdue: nothing is fetched or sent until the platform takes work again
        waiting = self.platform.paused()
        if waiting:
            time.sleep(min(waiting, 30))
            return
        due = getattr(self, "config_due", None)
        forced = bool(due and due.is_set())
        if forced:
            due.clear()
        self.sync(force=forced)
        self.report()
        #-- the secretary: the console's sign-in and listing requests, tokens refreshed before they end
        self.tend_connectors(forced)
        #-- a server that didn't answer is tried again soon (connectors.RETRY_FIRST_S), not at the next config sync
        connectors = self.__dict__.get("connectors")
        if connectors is not None and connectors.due_retries():
            self.chore(lanes.CONNECTORS, "connectors retry", lambda: connectors.retry(self.platform))
        if self.worker is not None and not self.worker.is_alive():
            self.task_ended()
        if self.worker is None:
            #-- an idle chat's conversation closes, and the chats' old workspaces go (inner.Sessions, THREAD_WORKSPACE_DAYS)
            self.work.sessions.reap()
            if time.time() - self.pruned_at > 3600:
                self.pruned_at = time.time()
                kept = self.work.sessions.kept
                pruned = prune_thread_workspaces(self.work.state_dir, {kept.workdir} if kept else set())
                if pruned:
                    log(f"deleted {pruned} chat workspace(s) unused for a while")
                pruned = prune_saved_runs(self.work.state_dir)
                if pruned:
                    log(f"deleted {pruned} task conversation(s) unused for {SAVED_RUN_DAYS} days")
        if time.time() - getattr(self, "asks_tended_at", 0.0) > 300:
            #-- questions nobody answered: one reminder to a person, an agent's to whoever runs it
            self.asks_tended_at = time.time()
            self.chore(lanes.ASKS, "unanswered questions", self.tend_asks)
        self.tend_memory()
        self.tend_layers()
        self.tend_knowledge()
        self.take_fed()
        self.take_apps()
        self.take_jobs()
        self.take_follow_ups()
        self.take_answers()
        self.start_turns()
        self.close_sessions()
        if self.worker is not None:
            #-- a task runs: the inbox waits (it holds the next work); the console and the channels go on
            self.worker.join(2)
            return
        inbox = self.poll("inbox")
        if not inbox.due():
            #-- until the next poll is due; a turn waiting to start is looked at every second
            channels = getattr(self, "channels", None)
            #-- a message from an app waiting out its burst window (chat_queue.BURST_S) is looked at again in a second
            busy = self.router.waiting() or self.router.running_turns() or (channels is not None and channels.queue is not None and channels.queue.waiting() > len(self.under_way))
            polls = [inbox] + ([self.poll("follow_ups")] if self.watched() else [])
            wait = min([1.0] if busy else [20.0] + [poll.left() for poll in polls])
            if channels is not None and (channels.items or getattr(self, "wake", None) is not None):
                #-- a message to one of its apps (its listener saved it), or a signal on the wake socket, ends the wait at once
                if channels.arrived.wait(wait):
                    channels.arrived.clear()
            else:
                self.pause(wait)
            return
        items = self.platform.call("POST", "/agent-runtime/inbox/receive", {"max": 1, "waitSeconds": 0, "leaseSeconds": LEASE_SECONDS}, timeout=40)["items"]
        received = time.time()
        inbox.found(bool(items))
        for item in items:
            if self.worker is not None:
                #-- the worker took the one before (a task, a check, a review): this one comes back once it is free
                self.retry_soon(item)
                continue
            #-- an item waiting behind a long one whose lease ran out: the platform hands it out again; taken then, it is handled once
            if time.time() - received > LEASE_SECONDS - LEASE_MARGIN_SECONDS:
                log(f"{item['kind']} {item['id']} waited past its lease: taking it again next")
                continue
            try:
                self.take_item(item)
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"could not handle {item['kind']} {item['id']}: {error}")
                self.retry_soon(item)
            except Exception:  # noqa: BLE001 - one bad item doesn't stop the agent; its lease brings it back
                traceback.print_exc()
                self.retry_soon(item)

    def take_item(self, item: dict) -> None:
        """One inbox item: a message (the console, another agent) goes through the flow like any (an agent's feedback is also
        kept as a lesson); tasks, reviews and the team's own messages (trust checks, reports, syncs) go to the task loop."""
        message = item.get("message")
        if item["kind"] == "TASK":
            self.start_task(item)
            return
        if item["kind"] == "REVIEW":
            #-- a review can take long (a PM merges, watches the release, tests it in a browser): on the worker, as a task
            self.start_review(item)
            return
        if item["kind"] == "REVIEWED":
            self.chore(lanes.INBOX, f"REVIEWED {item['id']}", lambda: self.inbox_chore(item, lambda: self.work.handle_reviewed(item)))
            return
        source = next((each for each in self.sources.values() if isinstance(each, RelaySource) and message and each.claims(message)), None)
        if source is None:
            #-- the team's own messages (trust checks and answers, reports, syncs), in the order they came
            self.chore(lanes.INBOX, f"message {item['id']}", lambda: self.inbox_chore(item, lambda: self.work.handle_message(message) if message else None))
            return
        state = source.pointer(str(message["id"]), item["leaseToken"])
        if state == "ack":
            self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
            return
        if state == "held":
            return
        incoming = source.incoming(item)
        if incoming:
            self.receive(incoming, source)

    #-- when the jobs were last fetched without success: tried again at most once a minute
    jobs_failed_at = 0.0

    def take_jobs(self) -> None:
        """The agent's jobs that are due (jobs.py): each slot is marked run on the platform first, so it runs once, then
        it goes through the flow as a message from whoever set the job (sources.JobSource)."""
        schedule: Schedule | None = getattr(self, "schedule", None)
        if schedule is None or time.time() - self.jobs_failed_at < 60:
            return
        try:
            schedule.refresh(self.config.get("jobsVersion"))
            due = schedule.due(int(time.time() * 1000))
        except (PlatformError, OSError) as error:
            self.jobs_failed_at = time.time()
            log(f"jobs: not fetched ({error})")
            return
        source = self.sources["job"]
        for job, slot in due:
            #-- a check job (on a task of its own) runs in that task's work, with its computer: one piece of work at a
            #-- time, so it waits (its slot still due) while other work runs
            if job.task_id and getattr(self, "worker", None) is not None:
                continue
            try:
                if job.opened is None:
                    job.opened = self.keys.open_json(job.content, job_context(self.config["tenantId"], self.config["agentId"]))
                if not schedule.mark_run(job, slot):
                    continue
            except (PlatformError, KeySocketError, OSError, ValueError) as error:
                log(f"job {job.id}: not run now ({error})")
                continue
            if job.task_id:
                self.start_check(job, slot)
                continue
            incoming = source.incoming({"job": job, "slot": slot, "opened": job.opened})
            if incoming:
                self.receive(incoming, source)

    def pause_job(self, job_id: str) -> None:
        """A job whose giver isn't trusted now stops (it stays, paused, until they set it again)."""
        job = self.schedule.jobs.get(job_id)
        if not job:
            return
        try:
            self.schedule.disable(job)
        except (PlatformError, OSError) as error:
            log(f"job {job_id}: not paused ({error})")

    def take_apps(self) -> None:
        """What the agent's own Slack, Lark, Telegram and Google Chat apps received (channels.py, saved by their listeners), oldest first; a burst
        from one person in one place as one message. Each stays in the queue until done."""
        channels = getattr(self, "channels", None)
        if channels is None or channels.queue is None:
            return
        for item in channels.queue.take(self.under_way):
            source = self.sources.get(str(item.get("provider") or ""))
            if source is None:
                continue
            try:
                incoming = source.incoming(item)
            except (KeyError, TypeError, ValueError) as error:
                log(f"chat: an item that can't be read ({error})")
                channels.queue.failed(str(item.get("id")))
                continue
            if incoming:
                #-- its listener saved it then: the turn's timing log starts there (design/agent-loop-plan.md §2.1)
                if isinstance(item.get("seenAt"), (int, float)):
                    incoming.received_at = float(item["seenAt"]) / 1000
                self.receive(incoming, source)
        if time.time() - self.__dict__.get("queue_pruned_at", 0.0) > 3600:
            self.queue_pruned_at = time.time()
            channels.queue.prune()

    def take_follow_ups(self) -> None:
        """Messages in conversations under way that the platform's queue holds back until the first is acked: read
        directly (the console's chat, another agent's thread). Their pointers, when they come, are only acked."""
        threads = self.watched()
        poll = self.poll("follow_ups")
        if threads - self.__dict__.get("followed", set()):
            #-- a conversation just started: its follow-ups are looked for from the first step
            poll.soon()
        self.followed = threads
        if not threads or not poll.due():
            return
        anything = False
        for source in self.sources.values():
            try:
                found = source.follow_ups(threads)
            except (PlatformError, KeySocketError, OSError) as error:
                log(f"{source.provider}: follow-ups not read ({error})")
                continue
            for incoming in found:
                anything = True
                self.receive(incoming, source)
        poll.found(anything)

    def watched(self) -> set[str]:
        """The conversations under way whose follow-ups are read directly."""
        threads = self.router.watching() | self.work.watching()
        if self.worker is not None:
            #-- while a task runs, the inbox isn't read: the console is
            threads.add(f"console:{self.config.get('agentId')}")
        return threads

    def take_fed(self) -> None:
        """Messages the running task took in: done at their source, and kept in their conversation."""
        for incoming in self.work.taken_messages():
            self.memory.digest(incoming.thread, "user", incoming.said, sender=self.party_of(incoming), project="", held_by=self.held_by(incoming))
            self.finish(incoming, self.sources[incoming.provider], "work")

    def tend_asks(self) -> None:
        try:
            self.work.tend_asks()
        except (PlatformError, KeySocketError, ModelError) as error:
            log(f"unanswered questions not tended: {error}")

    def retry_soon(self, item: dict) -> None:
        """A failed item comes back in a minute (the same pointer: the crash guard counts it), not after its full lease."""
        try:
            self.platform.call("POST", "/agent-runtime/inbox/extend", {"leaseToken": item["leaseToken"], "leaseSeconds": 60})
        except PlatformError:
            pass

    def tend_memory(self, flush_now: bool = False, task_ended: bool = False) -> None:
        self.chore(lanes.MEMORY, f"memory{' after work' if task_ended else ''}{' flush' if flush_now else ''}", lambda: self.keep_memory(flush_now, task_ended))

    def keep_memory(self, flush_now: bool = False, task_ended: bool = False) -> None:
        """Restore first (once per computer), then compaction + snapshot when due, else a flush when ops wait long enough.
        Memory never stops the agent: a failure is logged and tried again later."""
        cfg = self.config
        if not cfg:
            return
        ids = (self.platform, self.keys, cfg["tenantId"], cfg["agentId"])
        try:
            if not self.memory.restored:
                if time.time() - self.restore_at < RESTORE_EVERY_S:
                    return
                self.restore_at = time.time()
                self.memory.key_id = self.keys.whoami().get("keyId")
                handed_over = bool(self.platform.call("GET", "/agent-runtime/memory/config").get("readable"))
                log(f"memory restored from the company's storage: {self.memory.restore(*ids, handed_over=handed_over)} entries")
            #-- once, also on a computer that restored before this runtime: each cleanup is marked done in memory
            retired = self.memory.retire_work_log()
            if retired:
                log(f"memory: {retired} task details and review notes retired (the task board has them; memory keeps a pointer per task)")
            if self.memory.compaction_due() or (task_ended and self.memory.ops_since_snapshot()):
                judge = self.ask if self._can_ask() else None
                stats = self.memory.compact(judge)
                key = self.memory.snapshot(*ids)
                self.flushed_at = time.time()
                log(f"memory compacted ({', '.join(f'{k} {v}' for k, v in stats.items() if v) or 'nothing to change'}); snapshot {key}")
            elif self.memory.pending() and (flush_now or time.time() - self.flushed_at >= FLUSH_EVERY_S):
                flushed = self.memory.flush(*ids)
                self.flushed_at = time.time()
                if flushed:
                    log(f"flushed {flushed} memory ops")
        except MemoryLocked as error:
            log(f"memory waits for the owner's console to hand it to this computer's key ({error})")
        except (PlatformError, KeySocketError, OSError, ValueError) as error:
            log(f"memory sync failed: {error}")

    def tend_layers(self, force: bool = False) -> None:
        self.chore(lanes.MEMORY, "shared memory", lambda: self.keep_layers(force))

    def keep_layers(self, force: bool = False) -> None:
        """The shared layers (docs/shared-memory-plan.md): fetched when the platform signals new ops (MEMORY), else every
        CONFIG_EVERY_S; this agent's own batches that didn't go out are sent then. Never stops the agent."""
        layers, cfg = getattr(self, "layers", None), self.config
        if layers is None or not cfg:
            return
        due = getattr(self, "layers_due", None)
        signalled = bool(due and due.is_set())
        if not (force or signalled or time.time() - getattr(self, "layers_at", 0.0) >= CONFIG_EVERY_S):
            return
        if due:
            due.clear()
        self.layers_at = time.time()
        try:
            team = self.work.team()
            mine = self.config.get("agentId")
            layers.sync(cfg["tenantId"], lambda ids: self.work.keys_of([agent for agent in ids if agent != mine]), team["keys"])
        except (PlatformError, KeySocketError, OSError, ValueError) as error:
            log(f"shared memory not synced: {error}")

    def tend_knowledge(self) -> None:
        """Knowledge this agent processes into shared memory (docs/shared-memory-plan.md): one item at a time, in a thread
        of its own (a file's conversion and its extraction take minutes), the next at a later step. What is due is known
        from the knowledge sync, and fetched again now and then while items wait (a PM's time to take one, a retry)."""
        knowledge, layers, cfg = self.knowledge, getattr(self, "layers", None), self.config
        if layers is None or not cfg or cfg.get("role") not in (ontology.SECRETARY, ontology.PROJECT_MANAGER):
            return
        running = getattr(self, "knowledge_thread", None)
        if running is not None and running.is_alive():
            return
        if knowledge.queue_due():
            try:
                knowledge.refresh_queue(self.platform)
            except PlatformError as error:
                log(f"knowledge to process not fetched: {error}")
                knowledge.queue_at = time.time()
        if knowledge.next_due() is None:
            return

        def run() -> None:
            try:
                writers = self.work.team()["keys"]
                done = knowledge.process_next(self.platform, self.keys, layers, self.ask, cfg.get("name", ""), cfg.get("role", ""), cfg["tenantId"], writers)
                if done:
                    self.channels.arrived.set()
            except Exception as error:  # noqa: BLE001 - a broken item never stops the agent
                log(f"knowledge processing stopped: {type(error).__name__}: {error}")

        self.knowledge_thread = threading.Thread(target=run, name="knowledge", daemon=True)
        self.knowledge_thread.start()

    def _can_ask(self) -> bool:
        try:
            self.provider()
            return True
        except ModelError:
            return False


#-- a provider that said it's out of credit is tried again after this long (sooner when the providers change)
#-- how long a provider out of credit or rate limited is set aside before calls start from the first again
PROVIDER_ASIDE_S = 5 * 60


def wait_for_key(keys: KeySocket) -> None:
    while True:
        try:
            if keys.whoami().get("endorsed"):
                return
        except (OSError, KeySocketError):
            pass
        log("waiting for fleet-host's key socket and the confirmed key")
        time.sleep(10)


def main() -> None:
    api = os.environ.get("FLEET_API")
    socket_path = os.environ.get("FLEET_SOCKET", "/run/fleet/keys.sock")
    state_dir = os.environ.get("FLEET_STATE", "/fleet")
    if not api:
        print("agent-runtime: FLEET_API is not set (fleet-host starts this container)", file=sys.stderr)
        sys.exit(2)
    os.makedirs(state_dir, exist_ok=True)
    agent_user.setup(state_dir)
    keys = KeySocket(socket_path)
    wait_for_key(keys)
    agent = Agent(api, keys, state_dir)
    #-- a kept conversation's browser and terminal close with the runtime
    atexit.register(agent.work.sessions.close_all)
    atexit.register(agent.turns.sessions.close_all)
    #-- its apps' connections close with it (a Lark app's long connection is a child process)
    atexit.register(agent.channels.stop)
    #-- before any browser opens: it connects to the sound card when it starts (the owner may hear a hand-over's page)
    start_sound_card(log)
    log(f"agent-runtime {RUNTIME_VERSION} started for agent {os.environ.get('FLEET_AGENT_ID', '?')}")
    #-- the first run doesn't wait for OpenHands to import, and the platform can wake the loop at once
    preload(log)
    agent.start_wake()
    atexit.register(agent.wake.stop)
    while True:
        try:
            agent.step()
        except BillOverdue:
            log("the company's bill is overdue: work is paused until it's paid (checking again every 5 minutes)")
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"loop: {error}; retrying")
            time.sleep(5)
        except Exception:  # noqa: BLE001 - the loop keeps going; the error is logged
            traceback.print_exc()
            time.sleep(5)


if __name__ == "__main__":
    main()
