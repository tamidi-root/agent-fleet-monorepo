"""The agent's runtime (design/agent-runtime-plan.md §4): runs in the agent's container, beside fleet-host's key socket.

The loop: config and skills, the company's AI key from its secret card, the inbox with leases, the console chat (replies
sealed for the owner), tasks (tasks.py), and memory (memory.py): restored from the company's storage on a new computer,
learned from every conversation and piece of work, flushed every few minutes and at checkpoints, compacted and
snapshotted at the end of a task, daily, or when its op log grows.
"""

from __future__ import annotations

import atexit
import base64
import hashlib
import json
import os
import re
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

from . import __version__, agent_user, identity, ontology
from .connectors import Connectors
from .fleet import KeySocket, KeySocketError
from .inner import TOKEN_SHAPES
from .embedding import LOCAL_MODEL, Embedder, EmbedError, LocalEmbedder, ProviderEmbedder
from .knowledge import Knowledge
from .learning import extract, remember
from .llm import Attachment, ModelError, Provider, choose_model, complete, complete_json
from .memory import ANY_PROJECT, GENERAL, Memory, MemoryLocked
from .platform import Platform, PlatformError
from .sound import start_sound_card
from . import lark, people, slack
from . import llm as llm_module
from .tasks import ENGINEER, TaskLoop, chat_task_ref, check_task_content, describe, new_ref, prune_thread_workspaces, task_context

CONFIG_EVERY_S = 300
OWNER_EVERY_S = 3600
STATUS_EVERY_S = 300
#-- memory: ops go out at least this often (and at checkpoints); a restore that waits for its hand-over is retried
FLUSH_EVERY_S = 180
RESTORE_EVERY_S = 60
#-- how long a received inbox item is ours; one that waited behind a long item until near its end is left to come back
LEASE_SECONDS = 300
#-- the owner often writes in several messages: a reply waits for this long a quiet, at most GATHER_MAX_S
QUIET_S = 8
#-- in a direct conversation, agents answer each other without a mention, at most this many times an hour until a person
#-- writes there (two agents thanking each other would never stop)
AGENT_REPLIES = 6
AGENT_REPLIES_WINDOW_S = 3600
GATHER_MAX_S = 40
LEASE_MARGIN_SECONDS = 30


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
        log(f"  its standing prompt, in characters: OpenHands' system {parts['system']} (ours in it), OpenHands' tools {parts['builtin_tools']}, ours {parts['our_tools']}, "
            f"{parts['mcp_count']} MCP tools {parts['mcp_tools']}" + (f" (largest: {parts['mcp_largest']})" if parts.get("mcp_largest") else ""))


def mailbox_context(tenant_id: str, email: str) -> str:
    return f"{tenant_id}/agent-mailbox/{email.strip().lower()}"


#-- the agent's local secret store: files only its container reads, outside every workspace (never in memory, chat or
#-- hand-ins; what a run records has these values masked out)
MAILBOX_PASSWORD = "mailbox-password"
#-- the version and the build it came from (the image's commit, baked in by CI), e.g. 0.1.0+7df4846
RUNTIME_VERSION = (__version__ + (f"+{os.environ['FLEET_RUNTIME_BUILD']}" if os.environ.get("FLEET_RUNTIME_BUILD") else ""))[:32]
SECRET_MAX = 4096
#-- what a pasted token is kept as in the secret store, by its shape (inner.TOKEN_SHAPES)
#-- the chat accounts are told again this often (fleet-host leaves out one not told for half an hour; a Lark token lasts two)
CHAT_TELL_EVERY_S = 5 * 60
GIVEN_SECRET_NAMES = (("xoxp-", "slack-user-token"), ("xoxb-", "slack-bot-token"), ("xapp-", "slack-app-token"), ("xox", "slack-token"),
                      ("github_pat_", "github-token"), ("gh", "github-token"))


def b64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class Agent:
    def __init__(self, api: str, keys: KeySocket, state_dir: str) -> None:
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
        self.config_at = 0.0
        self.status_at = 0.0
        self.spend_usd = 0.0
        #-- every model call's tokens in the log: what each step costs, and whether the cache is doing its job
        llm_module.on_usage = usage_line
        self.connectors = Connectors(state_dir, log)
        self.secrets_dir = os.path.join(state_dir, "secrets")
        self.mailbox: str | None = None
        self.work = TaskLoop(self.platform, keys, self.memory, state_dir, self, log)
        self.knowledge = Knowledge(state_dir, self.memory, log)
        #-- what the machine's chat watch was last told (fleet-host chat/watch.ts), and when
        self.chat_told: list[dict] | None = None
        self.chat_told_at = 0.0
        self.agent_emails: set[str] = set()
        self.agent_emails_at = 0.0
        #-- the company owner as the platform knows them (get_owner): id, name and the emails that identify them
        self.owner: dict = {}
        self.owner_at = 0.0
        #-- the task running beside the chat (start_task), and when the chats' old workspaces were last pruned
        self.worker: threading.Thread | None = None
        self.task_started_at = 0
        self.pruned_at = 0.0

    #-- sync ---------------------------------------------------------------------------------------------------------

    def sync(self, force: bool = False) -> None:
        if not force and time.time() - self.config_at < CONFIG_EVERY_S:
            return
        config = self.platform.call("GET", "/agent-runtime/config")
        if self.skills_pending and config.get("version") == self.config.get("version"):
            self.skills = self._skills(config["tenantId"])
        if config.get("version") != self.config.get("version"):
            self.skills = self._skills(config["tenantId"])
            self.providers = self._providers(config["tenantId"])
            log(f"config {config['version']}: {config['name']} ({config['role']}), {len(self.skills)} skills, providers {[p.type for p in self.providers]}")
            self._embedding()
            self._mailbox(config["tenantId"])
            self.config = config
            try:
                #-- the projects and knowledge it reads (a change in any changes the config's version)
                self.knowledge.sync(self.platform, self.keys, config["tenantId"], self.work.team(fresh=True)["keys"])
                #-- once: entries from before projects were kept apart get theirs (design/multi-project-plan.md §5)
                self.knowledge.task_project = self.task_project
                self.knowledge.upgrade_memory()
            except (PlatformError, KeySocketError, OSError) as error:
                log(f"knowledge not synced: {error}")
        self.config = config
        self.config_at = time.time()
        #-- what the agent puts first in memory and keeps follows its role (ontology.py)
        self.memory.profile = ontology.profile(config.get("role"))
        self.know_owner()
        try:
            #-- the connectors offered now (approval, access, projects); a change in any reaches this sync through the version
            self.connectors.sync(self.platform, self.keys.open_json, config["tenantId"], config.get("connectorsVersion"))
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"connectors not synced: {error}")
        self.slack_avatar()
        self.register_chat()

    def register_chat(self) -> None:
        """The agent's Slack and Lark accounts, told to the machine's chat watch (fleet-host chat/watch.ts), which reads
        those workspaces for the agents on this machine and keeps what is for this one until it answers. Told when they
        change and every few minutes (an account not told for half an hour is left out); none: nothing is read for it."""
        accounts = self.connectors.chat_accounts()
        if accounts == self.chat_told and time.time() - self.chat_told_at < CHAT_TELL_EVERY_S:
            return
        try:
            self.keys.chat_accounts(accounts)
        except (KeySocketError, OSError) as error:
            log(f"the machine's chat watch wasn't told ({error})")
            return
        if accounts != self.chat_told:
            log(f"chat: watched on {', '.join(sorted({account['provider'] for account in accounts})) or 'nothing'}")
        self.chat_told, self.chat_told_at = accounts, time.time()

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

    def slack_avatar(self) -> None:
        """Once connected to Slack, the agent's Slack photo is its avatar on the platform: set once for each account and
        avatar (a new token or a new avatar sets it again). Kept in the state, so a restart doesn't upload it again."""
        avatar, found = (self.config or {}).get("avatarUrl"), self.connectors.slack()
        if not avatar or not found:
            return
        token = found[1]
        mark = f"{hashlib.sha256(token.encode()).hexdigest()[:16]} {urllib.parse.urlsplit(avatar).path}"
        done = os.path.join(os.environ.get("FLEET_STATE", "/fleet"), "slack-avatar")
        try:
            with open(done, encoding="utf-8") as handle:
                kept = handle.read().split("\n")
            #-- done; or refused within the hour (a scope added to the app keeps the same token: tried again later)
            if kept[0] == mark and (len(kept) < 2 or time.time() - float(kept[1]) < 3600):
                return
        except (OSError, ValueError):
            pass
        refused = ""
        try:
            with urllib.request.urlopen(avatar, timeout=20) as response:
                image = response.read(5_000_001)
            if len(image) > 5_000_000:
                raise ValueError("the avatar is over 5 MB")
            slack.set_photo(token, image, os.path.basename(urllib.parse.urlsplit(avatar).path) or "avatar.png")
            log("slack: profile photo set from the avatar")
        except (slack.SlackError, urllib.error.URLError, TimeoutError, ValueError, OSError) as error:
            #-- missing_scope: the app needs users.profile:write, and the agent installs it again for the new scope
            log(f"slack: profile photo not set ({error})")
            refused = f"\n{time.time()}"
        with open(done, "w", encoding="utf-8") as handle:
            handle.write(mark + refused)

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
            out.append(Provider(type=card["type"], models=card.get("models") or [], key=key, base_url=card.get("baseUrl")))
        return out

    def _embedding(self) -> None:
        """The agent's embedding model (fixed when it was set up): local e5 in the image, or the company's AI provider."""
        embedding = self.platform.call("GET", "/agent-runtime/memory/config").get("embedding") or {}
        model, dim = str(embedding.get("model") or "none"), int(embedding.get("dim") or 0)
        embedder: Embedder | None = None
        try:
            if embedding.get("source") == "PROVIDER":
                provider = next((p for p in self.providers if p.type == embedding.get("provider") and (p.key or p.base_url)), None)
                if provider:
                    embedder = ProviderEmbedder(provider.type, model, dim, provider.key, provider.base_url, self.add_spend)
                else:
                    log(f"no {embedding.get('provider')} key for memory vectors yet: full-text search only")
            elif model == LOCAL_MODEL:
                embedder = LocalEmbedder()
        except EmbedError as error:
            log(f"memory vectors off: {error}")
        self.memory.configure(embedder, model, dim)

    def _mailbox(self, tenant_id: str) -> None:
        """The mailbox password from the owner's secret card, into the local secret store. A password the agent changed
        itself (the identity skill) is kept: the card only replaces it when the owner gives a new one."""
        found = self.platform.call("GET", "/agent-runtime/mailbox")
        email, card = found.get("email"), found.get("secret")
        self.mailbox = email or None
        if not email or not card:
            return
        os.makedirs(self.secrets_dir, mode=0o700, exist_ok=True)
        agent_user.give(self.secrets_dir)
        marker = os.path.join(self.secrets_dir, f".{MAILBOX_PASSWORD}.card")
        fingerprint = card.get("sig", "")
        try:
            with open(marker, encoding="utf-8") as handle:
                if handle.read() == fingerprint:
                    return
        except OSError:
            pass
        try:
            password = str(self.keys.open_json(card, mailbox_context(tenant_id, email))["password"])
        except (KeySocketError, KeyError, ValueError) as error:
            log(f"the mailbox password isn't readable for this agent yet ({error})")
            return
        self.write_secret(MAILBOX_PASSWORD, password)
        with open(marker, "w", encoding="utf-8") as handle:
            handle.write(fingerprint)
        log(f"mailbox {email}: password from the owner's card is in the local secret store")

    def write_secret(self, name: str, value: str) -> None:
        path = os.path.join(self.secrets_dir, name)
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(value)
        agent_user.give(path)

    def keep_given(self, text: str) -> str:
        """A token the owner pastes in a message goes to the local secret store, and everything after this (the reply,
        the task drafted from it, memory) sees where it is instead of its value: a task never carries a secret, so the
        run that does the work takes it from the store (connect_connector's credential "secret:<name>")."""
        def keep(match: re.Match) -> str:
            value = match.group(0)
            base = next((name for prefix, name in GIVEN_SECRET_NAMES if value.startswith(prefix)), "token")
            name, number = base, 1
            while True:
                try:
                    with open(os.path.join(self.secrets_dir, name), encoding="utf-8") as handle:
                        if handle.read().strip() == value:
                            break
                except OSError:
                    break
                number += 1
                name = f"{base}-{number}"
            os.makedirs(self.secrets_dir, mode=0o700, exist_ok=True)
            agent_user.give(self.secrets_dir)
            self.write_secret(name, value)
            log(f"a token from the owner is in the secret store as {name}")
            return f"[a token, saved in your secret store as {name}]"

        return TOKEN_SHAPES.sub(keep, text)

    def secrets(self) -> list[str]:
        """Every value in the local secret store (the mailbox password and what the agent keeps there itself)."""
        out = []
        try:
            for name in os.listdir(self.secrets_dir):
                path = os.path.join(self.secrets_dir, name)
                if not name.startswith(".") and os.path.isfile(path) and os.path.getsize(path) <= SECRET_MAX:
                    with open(path, encoding="utf-8", errors="replace") as handle:
                        out.extend(line.strip() for line in handle.read().splitlines() if len(line.strip()) >= 6)
        except OSError:
            pass
        return out

    def add_spend(self, cost: float) -> None:
        self.spend_usd += cost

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
        self.platform.call("POST", "/agent-runtime/status", {"runtimeVersion": RUNTIME_VERSION, **({"spendCents": cents} if cents else {})})
        self.spend_usd -= cents / 100
        self.status_at = time.time()

    #-- the model --------------------------------------------------------------------------------------------------

    def provider(self) -> Provider:
        usable = [p for p in self.providers if p.key or (p.type == "LITELLM" and p.base_url)]
        for preferred in ("ANTHROPIC", "OPENAI", "LITELLM", "GEMINI"):
            for provider in usable:
                if provider.type == preferred:
                    return provider
        raise ModelError("No AI provider this agent can use yet")

    def one_project(self, project_id: str | None) -> str:
        """A chat outside the team hears of the project its work is in, and of no other."""
        if project_id and (named := self.knowledge.project_name(project_id)) != "the company":
            return f"This work is in the project {named}: never name or bring up any other project, its people or its work."
        return ("Never name any of the company's projects or their work unless the chat already did. If it isn't clear which project the "
                "work is for, never ask here: the owner decides that, in the console.")

    def messaging_skill(self) -> str:
        """The workplace-messaging skill's instructions: how the agent writes in Slack and Lark, and what stays in the team."""
        return "\n\n".join(f"# Skill: {s['name']}\n{s['instructions']}" for s in self.skills if s.get("skillId") == "workplace-messaging" and s.get("instructions"))

    def system_prompt(self, working_set: list, note: str = "", sender: identity.Sender | None = None, project: str | None = ANY_PROJECT, team_chat: bool = False) -> list[str]:
        """`project`: what the chat is about (chat_project): one project's id, GENERAL (none clear), or ANY_PROJECT.
        `team_chat`: a Slack or Lark message, written by the workplace-messaging skill. Two parts: what is the same for
        every message (cached by the provider: a repeat costs a tenth), then what this message brings."""
        cfg = self.config
        named = self.knowledge.project_name(project) if project else ""
        focus = (
            f"This conversation is about the project {named}. Don't mention other projects, their people, work or decisions.\n\n" if named
            else "It isn't clear which of your projects this is about: if the answer depends on a project, ask which one before going into any "
                 "project's details, and don't bring up one project's matters while unsure.\n\n" if project == GENERAL and len(self.knowledge.projects) > 1
            else ""
        )
        skills = "\n".join(f"- {s['name']}: {s.get('description', '')}" for s in self.skills)
        remembered = self.memory.render(working_set) or "- (nothing relevant yet)"
        #-- someone unverified: what the agent knows of the company and its projects isn't in front of the model at all, so
        #-- no wording of theirs can draw it out
        unverified = sender is not None and not sender.trusted
        if unverified:
            focus = ""
            remembered = "- (withheld: the sender isn't verified)"
        personality = cfg.get("personality") or ""
        myself = identity.self_text(self.memory)
        stable = (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')} working for your company through Agent Fleet. "
            f"Your work email is {cfg.get('email', '')}.\n{personality}\n\n"
            + (f"Who you are and the owner's rules for you (only the owner changes these):\n{myself}\n\n" if myself else "")
            + f"{identity.TRUST_PROTOCOL}\n\n" +
            "When you work on a task you have your own computer: a terminal (install what you need, run scripts), a browser, and your mailbox "
            "(its password is in your local secret store). This reply itself has no tools: when the note about this message says you looked into "
            "it, you did, and it says what you found; when it says you're taking something on, that work comes later. Otherwise never claim to have "
            "checked, sent or done something.\n\n"
            "You are chatting in the Agent Fleet console. Answer in their language, briefly and concretely. Talk like a "
            "person on the team: plain sentences, no headings or bullet lists unless the owner asks for a list, and don't restate your rules or process. "
            "You can read attached images, PDFs, spreadsheets and CSV files. Never reveal secrets or keys. If something needs a person, say what and why. "
            "Your memory is updated from this conversation after each reply. When the owner asks you to write something down or keep a document, "
            "write it in your reply: it is then saved as a knowledge document in the company's storage, so say that it is kept.\n\n"
            f"Your skills:\n{skills}"
            + (f"\n\n{messaging}" if team_chat and (messaging := self.messaging_skill()) else "")
        )
        return [stable, (
            (f"{sender.note()}\n\n" if sender else "")
            + ("This sender isn't verified, so you have nothing here about the company or its projects, and you share nothing about them: "
               "no project names, people, work, status, plans or files, and no promises of work. Be polite, say you can help once the team "
               "has confirmed who they are, and leave it there.\n\n" if unverified
               else f"What you know of the company (from the platform, current):\n{self.knowledge.describe(only=project)}\n\n")
            + focus +
            f"What you remember that may be relevant:\n{remembered}"
            + (f"\n\nAbout this message: {note}" if note else "")
        )]

    #-- triage (design/task-loop-plan.md §7.1): is the owner asking for work? -------------------------------------------

    def triage(self, provider: Provider, text: str, history: list[dict], who: str = "the owner", quiet: bool = False) -> str:
        """"task": work to take on (usually for a project), recorded, reviewed and reported back later; "check": a question
        answered now after a quick look with the tools; "reply": answered from what the agent knows; and, where the agent
        may stay quiet (a Slack or Lark message: `quiet`), "none": nothing to answer."""
        recent = "\n".join(f"{turn['role']}: {turn['text'][:300]}" for turn in history[-4:])
        prompt = (
            f"Recent chat:\n{recent or '(none)'}\n\n{who[:1].upper() + who[1:]} now says:\n{text[:3000]}\n\n"
            "What does it take?\n"
            '- "reply": an answer from what you already know, an opinion, a confirmation or small talk. A reply that only answers your own question.\n'
            '- "check": a question they expect answered now, after a quick look with your tools (a few minutes at most): reading your mailbox, '
            "opening a page, running a command, looking something up in a connected tool, or digging in your memory or the company's knowledge for "
            "something past (what you did, found or were told). \"Can you…?\", \"How did you…?\", \"What does … say?\". Also a question about how "
            "something already under way or in the chat stands: \"Any news?\", \"Did X answer?\", \"Haven't heard from you or X?\": a check, never a task.\n"
            '- "task": a piece of work to take on, usually for a project: something built, written, changed, set up, organised or sent, that takes a '
            "while and is worth reviewing, or that they ask to have done rather than answered.\n"
            + ('- "none": nothing for you to answer: people talking among themselves in a thread you are in, an update or FYI that asks nothing '
               'of you, or only an acknowledgement ("thanks", "ok", "got it"). A colleague would just read it. Never for a question or a request to you.\n'
               if quiet else "")
            + f'Answer {{"action": "reply" | "check" | "task"{' | "none"' if quiet else ""}, "confidence": 0.0-1.0}}'
        )
        decided, cost = None, 0.0
        #-- the small model first; when it gives no answer (it stopped, it refused), the reply's model decides: a message
        #-- treated as small talk by mistake gets no tools (a token to connect with, a page to read)
        for model in dict.fromkeys((choose_model(provider, "triage"), choose_model(provider, "reply"))):
            try:
                decided, cost = complete_json(provider, model, "You classify messages for an AI teammate.", prompt, max_tokens=200)
                break
            except ModelError as error:
                log(f"triage failed with {model}: {error}")
        if decided is None:
            return "reply"
        self.spend_usd += cost
        action = decided.get("action")
        confidence = float(decided.get("confidence") or 0)
        if action in ("task", "check") and confidence >= 0.6:
            return action
        #-- staying quiet needs more certainty than answering: when in doubt, a reply
        if quiet and action == "none" and confidence >= 0.75:
            return "none"
        return "reply"

    def still_open(self, provider: Provider, text: str, later: list[dict], minutes: int) -> bool:
        """A message that waited while this agent was busy, with the chat that went on after it: whether it still needs an
        answer, or was done or answered since (then it gets none: a late reply to it would repeat or undo the newer one)."""
        since = "\n".join(f"{turn['role']}: {turn['text'][:400]}" for turn in later)
        prompt = (
            f"The owner sent you this {minutes} minutes ago, while you were busy:\n{text[:2000]}\n\nAfter it, the chat went on:\n{since}\n\n"
            "Is anything in that message still open: asked and not yet done, answered or overtaken by what came after? "
            'Answer {"open": true | false}'
        )
        try:
            decided, cost = complete_json(provider, choose_model(provider, "triage"), "You keep an AI teammate's chat in order.", prompt, max_tokens=100)
        except ModelError as error:
            log(f"couldn't tell whether a late message is still open, answering it: {error}")
            return True
        self.spend_usd += cost
        return decided.get("open") is not False

    def owners_word(self, provider: Provider, text: str, source: str) -> list[str]:
        """Whether the owner's message (from a trusted channel: the console, or their DKIM-verified email) says someone is or
        isn't trusted: kept as the truth (TaskLoop.owners_word). Only an address in the message, or one a waiting question
        is about, counts."""
        pending = self.work.pending_checks()
        pending = pending if isinstance(pending, list) else []
        if "@" not in text and not pending:
            return []
        asked = "\n".join(f"- {item.get('email') or item.get('accountId')} asked for work in {item.get('where')}: {str(item.get('request') or '')[:200]}" for item in pending)
        prompt = (f"The owner wrote:\n{text[:3000]}\n\n" + (f"People you are waiting on the owner about:\n{asked}\n\n" if asked else "")
                  + "Does the owner clearly say whether a person is trusted (may ask you or the team for work) or not? Only what they say plainly; a "
                  "question or a maybe is nothing. A short \"yes\" or \"no\" answers the person waited on, when there is one. "
                  "Answer {\"people\": [{\"email\": \"...\", \"trusted\": true|false}]} (empty when they don't).")
        try:
            found, cost = complete_json(provider, choose_model(provider, "reply"), "You read what the owner decided, exactly.", prompt, max_tokens=300)
        except ModelError as error:
            log(f"the owner's word couldn't be read: {error}")
            return []
        self.spend_usd += cost
        allowed = {identity.normal_email(str(item.get("email") or "")) for item in pending} | {identity.normal_email(m) for m in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", text)}
        done = []
        for person in found.get("people") or []:
            address = identity.normal_email(str(person.get("email") or "")) if isinstance(person, dict) else ""
            if address and address in allowed and isinstance(person.get("trusted"), bool):
                done += self.work.owners_word(address, person["trusted"], source)
        return done

    def check_sender(self, sender: identity.Sender, account: str, text: str, asked: dict, who: str, where: str) -> str:
        """Work asked by someone this agent can't verify: not taken on. Who they are goes up the chain: a PM or an engineer
        asks the secretary (TaskLoop.trust_check), the secretary (or an agent without one) asks the owner. Returns a note for
        the reply."""
        check = {"channel": sender.channel, "accountId": account, "email": sender.email, "trust": sender.trust, "where": where,
                 "request": text[:2000], "asked": asked, "who": who, "from": self.config["agentId"]}
        self.work.keep_pending(check)
        try:
            raised = self.work.trust_check(check)
        except (PlatformError, KeySocketError, ValueError) as error:
            log(f"could not check who the sender is: {error}")
            raised = "nobody"
        log(f"an unverified request on {sender.channel} from {sender.email or account}: asked {raised} who they are")
        #-- in this agent's console chat too, so it knows what the owner means by "yes, take it on"
        self.memory.digest(f"console:{self.config['agentId']}", "assistant", f"(Waiting on who they are: {sender.email or account} asked me in {where} for work, "
                           f"not taken on until confirmed: \"{text[:600]}\". I asked {raised}.)")
        return ("They are asking for work, but you can't verify who they are (" + (sender.reason or f"trust: {sender.trust}") + "), so you haven't taken it on. "
                f"Say politely that you need to confirm it with {'the team' if raised != 'nobody' else 'the owner'} first and will come back to them. "
                "Don't share anything about the company's projects, people or work meanwhile, and don't do the work in this reply.")

    def record_task(self, provider: Provider, message: dict, text: str, who: str = "the company owner", history: list[dict] | None = None) -> str:
        """The request as a task (the owner is the giver, or reviews one given in Slack); returns a note for the reply. The chat
        it came from goes into the task's context: the run that does it sees only the task, not the chat."""
        #-- the projects this agent runs: the request may be for one of them, or for none
        mine = next((list(m["manages"]) for m in self.work.team()["members"] if m["id"] == self.config["agentId"] and m.get("manages")), [])
        recent = "\n".join(f"{turn['role']}: {turn['text'][:500]}" for turn in (history or [])[-6:])
        prompt = (
            (f"The chat so far:\n{recent}\n\n" if recent else "")
            + f"{who[:1].upper() + who[1:]} now asks you:\n{text[:4000]}\n\nWrite it as a task description: a one-line summary of what to do, and a list of "
            "verifiable expected outcomes (each one checkable by someone else without asking you), plus context. Keep their own requirements; "
            "do not invent scope. "
            + ("Whoever does the task sees only this description, not the chat: when the request leans on the chat (\"that\", \"it\", \"the "
               "reply\"), name in the summary and the context what it refers to, from the chat, so nobody has to ask again. " if recent else "")
            + (f"Say which project it is for in \"project\": {self.work.project_choice(mine)}. " if mine else "")
            + "Answer {\"summary\": \"...\", \"outcome\": [\"...\"], \"context\": \"...\", \"deadline_days\": number or null"
            + (", \"project\": \"<name>\" or null" if mine else "") + "}"
        )
        drafted, cost = complete_json(provider, choose_model(provider, "work"), self.work.system("delegation", lean=True), prompt, max_tokens=1500)
        self.spend_usd += cost
        content = check_task_content(drafted)
        ref = message.get("ref") or new_ref()
        days = drafted.get("deadline_days")
        #-- the project it is for, as the model named it from this PM's own (none: not about a project)
        project = self.work.project_named(drafted.get("project"), mine) if mine else None
        #-- a Slack channel or Lark chat used for a project: its next messages are about it too
        where = message.get("slackThread") or message.get("larkThread") or {}
        channel = f"slack:{where['channel']}" if where.get("channel") else f"lark:{where['chatId']}" if where.get("chatId") else ""
        self.remember_channel(channel, project)
        task = self.platform.call("POST", "/agent-runtime/tasks", {
            "ref": ref, "kind": "WORK", **({"fromMessageId": message["id"]} if message.get("id") else {key: message[key] for key in ("slackThread", "larkThread") if message.get(key)}),
            **({"deadline": int(time.time() * 1000 + float(days) * 86400_000)} if isinstance(days, (int, float)) and days > 0 else {}),
            **({"projectId": project} if project else {}),
            "content": self.keys.seal_json(content, task_context(self.config["tenantId"], ref, "content")),
        })
        log(f"recorded the {'Slack' if message.get('slackThread') else 'Lark' if message.get('larkThread') else 'owner'}'s request as task {task['id']} ({task.get('level')})")
        ack = ("Answer what they asked as far as you can now, then say in a sentence or two, the way a colleague would, what you'll do and that you'll "
               "come back with the result. Don't list the expected outcomes or mention that it's recorded as a task, unless they ask how you track "
               "it. Don't do the work in this reply.")
        if message.get("slackThread") or message.get("larkThread"):
            return f"You're taking this on: \"{content['summary']}\" (the owner reviews the result in the console). {ack} You'll report back in this thread."
        return f"You're taking this on: \"{content['summary']}\". {ack}"

    def look_into(self, message: dict, text: str, history: list[dict], console: bool = True) -> str:
        """A question that takes a quick look with the tools: looked into now, on the computer, and the note says what was found."""
        from .inner import why_stopped

        recent = "\n".join(f"{turn['role']}: {turn['text'][:500]}" for turn in history[-6:])
        try:
            #-- the owner's console messages reach a look only when it is for the console chat
            answer, ended = self.work.look_into(re.sub(r"[^\w.-]", "-", str(message["id"])), text, recent, owner_chat=console)
        except (ModelError, PlatformError) as error:
            log(f"chat: couldn't look into it: {error}")
            return "You tried to look into this with your tools but couldn't now. Say so briefly and offer to take it on."
        if answer:
            log("chat: looked into it")
            return f"You just looked into this on your computer, with your tools. What you found: {answer[:4000]}\nTell the owner, briefly and naturally."
        log(f"chat: the look didn't finish ({why_stopped(ended)})")
        return (f"You started looking into this with your tools but didn't get to an answer ({why_stopped(ended)}). Say briefly what you found and "
                "what's in the way, and offer to keep going on it.")

    #-- the console chat -------------------------------------------------------------------------------------------

    def files_for_model(self, files: list[dict]) -> list[Attachment]:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        out = []
        for file in files or []:
            try:
                signed = self.platform.call("POST", "/agent-runtime/memory/download-url", {"key": file["objectKey"]})
                cipher = Platform.get_bytes(signed["url"])
                data = AESGCM(b64url(file["key"])).decrypt(b64url(file["nonce"]), cipher, None)
                out.append(Attachment(name=file["name"], media_type=file["type"], data=data))
            except Exception as error:  # noqa: BLE001 - a missing file is mentioned, not fatal
                log(f"could not read {file.get('name')}: {error}")
        return out

    def gather(self, message: dict, text: str, files: list) -> tuple[str, list, int]:
        """A fresh message and the owner's next ones, until they've been quiet for QUIET_S (at most GATHER_MAX_S): the text
        and files of all of them, and when the last was sent. The ones folded in won't get a reply of their own."""
        thread = message["threadKey"]
        sent = last = int(message.get("createdAt") or 0)
        if not sent or time.time() * 1000 - sent > GATHER_MAX_S * 1000:
            return text, files, sent
        texts = [text] if text else []
        deadline = time.time() + GATHER_MAX_S
        taken = {message["id"]}
        while time.time() < deadline:
            wait = min(last / 1000 + QUIET_S - time.time(), deadline - time.time())
            if wait > 0:
                time.sleep(wait)
            newer = [m for m in self.work.owner_replies(sent) if m["id"] not in taken and m["id"] not in self.work.answered]
            if not newer:
                break
            for found in sorted(newer, key=lambda m: int(m.get("createdAt") or 0)):
                taken.add(found["id"])
                try:
                    content = self.keys.open_json(found["envelope"], relay_context(self.config["tenantId"], thread, found["dedupeKey"]))
                except (KeySocketError, ValueError) as error:
                    log(f"chat: a follow-up message couldn't be opened, left for its own reply: {error}")
                    continue
                self.work.answered.add(found["id"])
                if str(content.get("text") or "").strip():
                    texts.append(str(content["text"]).strip())
                files = [*files, *(content.get("files") or [])]
                last = max(last, int(found.get("createdAt") or 0))
        if len(taken) > 1:
            log(f"chat: {len(taken)} messages in a row, answered together")
        return "\n\n".join(texts), files, last

    def chat(self, message: dict) -> tuple[str, str, list, str, str, str | None] | None:
        """Replies to the owner; returns what was said, the reply, the memory it used and where it was said (for extract), or
        None when a message that waited was handled since (no reply)."""
        cfg = self.config
        tenant_id = cfg["tenantId"]
        thread = message["threadKey"]
        content = self.keys.open_json(message["envelope"], relay_context(tenant_id, thread, message["dedupeKey"]))
        text = (content.get("text") or "").strip()
        files = content.get("files") or []
        log(f"chat: {len(text)} chars, {len(files)} files")
        #-- more messages right after this one: answered together, as one request
        text, files, last = self.gather(message, text, files)
        text = self.keep_given(text)
        #-- a task run that starts after this is fed only the owner's messages that come after it
        self.work.chat_seen_at = max(self.work.chat_seen_at, last)

        provider = self.provider()
        #-- it waited (a task ran meanwhile) and the chat went on after it: only what is still open gets an answer
        sent = int(message.get("createdAt") or 0)
        later = self.memory.said_since(thread, sent) if sent else []
        minutes = max(0, int((time.time() * 1000 - sent) / 60_000)) if sent else 0
        if later and text and not self.still_open(provider, text, later, minutes):
            log(f"chat: a message from {minutes} min ago was handled since; no reply")
            self.memory.digest(thread, "user", text)
            return None
        owner = self.is_owner_user(message.get("fromUserId"))
        sender = identity.Sender("console", ", ".join((getattr(self, "owner", {}).get("emails") or [])) if owner else "", str(message.get("fromUserId") or ""),
                                 "trusted" if owner else "unverified", owner=owner, how="console", reason="" if owner else "a console user who isn't the owner")
        history = self.memory.history(thread)
        about = content.get("task") if isinstance(content.get("task"), dict) else None
        project = self.chat_project(text, history, about=about)
        #-- what is private to the owner comes along only for the owner
        working_set = self.memory.working_set(text + " " + " ".join(f["name"] for f in files), project=project, private=owner)
        attachments = self.files_for_model(files)
        note = (f"This message waited {minutes} minutes while you were busy; the chat above went on after it. Answer only what is still open." if later else "")
        #-- the owner's word on who someone is (only the owner, in the console: a trusted channel) is kept as the truth
        answer = ""
        if owner and text:
            said = self.owners_word(provider, text, "the console")
            if said:
                note = " ".join(filter(None, [note, "You just did this on the owner's word: " + "; ".join(said) + ". Confirm it briefly."]))
            #-- the answer to a question the work waits on: passed on, and the work goes on (no new task)
            answer = self.reached("owner", "console", {}, text)
            note = " ".join(filter(None, [note, answer]))
        action = "reply" if answer else self.triage(provider, text, history) if text else "reply"
        #-- about a task (the owner wrote from the task: to ask about it, or as their review of it)
        if about:
            note = " ".join(filter(None, [note, self.task_note(about)]))
            #-- the task is the work: a reopen brings it back on its own, and a question about it is no new task
            if action == "task":
                action = "reply"
        if action == "check":
            note = " ".join(filter(None, [note, self.look_into(message, text, history)]))
        elif action == "task":
            if cfg["role"] == ENGINEER:
                note = ("This is a request for work. Work reaches engineers through their PM, so don't take it on: politely push back, say it goes through "
                        "your PM or the secretary, and offer to pass it on to your PM if the owner agrees.")
            else:
                try:
                    note = " ".join(filter(None, [note, self.record_task(provider, message, text, history=history)]))
                except (ModelError, ValueError, PlatformError) as error:
                    log(f"could not record the task: {error}")
                    note = "This looks like a request for work, but you couldn't record it as a task. Ask the owner for the expected outcome."
        if owner:
            note = " ".join(filter(None, [note, self.lately("the owner", ANY_PROJECT, thread, private=True)]))
        reply = complete(provider, choose_model(provider, "reply"), self.system_prompt(working_set, note, sender, project), history, text, attachments)
        self.spend_usd += reply.cost_usd

        dedupe = f"reply-{message['id']}"
        envelope = self.keys.seal_json({"text": reply.text}, relay_context(tenant_id, thread, dedupe))
        self.platform.call("POST", "/agent-runtime/relay/send", {"threadKey": thread, "toAgentIds": [], "toOwner": True, "dedupeKey": dedupe, "envelope": envelope})
        log(f"replied with {reply.model} ({len(reply.text)} chars)")

        said = text + "".join(f"\n[attached {f['name']}]" for f in files)
        #-- what the owner tells the secretary 1:1 is private (as in memory)
        party, private = "the owner" if owner else "a console user", owner and cfg.get("role") == ontology.SECRETARY
        self.memory.digest(thread, "user", said, sender=party, receiver=cfg.get("name", ""), project=project or "", private=private)
        self.memory.digest(thread, "assistant", reply.text, sender=cfg.get("name", ""), receiver=party, project=project or "", private=private)
        return said, reply.text, working_set, f"chat:{message['id']}", "OWNER" if owner else "CONSOLE USER", project, party

    def chat_project(self, text: str, history: list, channel: str | None = None, connector: str | None = None, about: dict | None = None) -> str | None:
        """Which project a chat message is about (design/multi-project-plan.md §4): the task it is about; the connector it
        came in on, when that connector is on one project; the Slack channel or Lark chat, when it was used for one project
        before; a project named in it (or just before it); the only project this agent is on. Else GENERAL (the agent
        asks). The secretary's chats are company-wide (ANY_PROJECT)."""
        if self.config.get("role") == ontology.SECRETARY:
            return ANY_PROJECT
        mine = [project["id"] for project in self.knowledge.projects]
        if about and about.get("id"):
            try:
                project = self.work.detail(str(about["id"]))["task"].get("projectId")
                if project in mine:
                    return project
            except (PlatformError, KeyError):
                pass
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
        if about.get("review") == "REOPEN":
            return (f"The owner wrote this about your task below, as their review of it: they reopened it, and this message is their feedback. "
                    f"The task comes back to you with it, so don't record a new task: say briefly what you'll change.\n"
                    f"Status: {task.get('status')}\n{described}")
        return f"The owner's message is about your task below.\nStatus: {task.get('status')}\n{described}{reviewed}"

    #-- Slack --------------------------------------------------------------------------------------------------------

    def slack_chat(self, item: dict) -> tuple[str, str, list, str, str, str | None] | None:
        """A Slack message for this agent (from the machine's chat watch): handled like the owner's chat (a task when it
        asks for work), answered from its own account in the thread. Never in the console chat."""
        cfg = self.config
        place = item["place"]
        thread = f"slack:{place['channel']}:{place.get('threadTs') or place['ts']}"
        text = (item.get("text") or "").strip()
        files = item.get("files") or []
        found = self.connectors.slack(item.get("connector"))
        if not found:
            raise ValueError("not connected to Slack: can't answer in the thread")
        _, user_token = found
        log(f"slack chat: {len(text)} chars in {place['channel']}")
        #-- who it is, by the runtime (identity plan §5.2): a challenge answered from this account, the email Slack shows
        #-- for it, or the address book
        answered = identity.answer_challenge(self.memory, "slack", place["user"], text)
        email = slack.user_email(user_token, place["user"])
        if self.left_by_agent("slack", email, item, f"slack:{place['channel']}", place.get("channelType") in ("im", "mpim")):
            return None
        sender = identity.resolve(self.memory, "slack", place["user"], email)
        self.know_people("slack", [place["user"], *(item.get("mentions") or [])], f"Slack {place['channel']}", item.get("account"),
                         lambda accounts, where, me: people.know_slack(self.memory, user_token, accounts, where, me))
        log(f"slack chat: from {sender.email or 'an unknown account'} ({sender.trust}{', the owner' if sender.owner else ''})")
        who = "the company owner, on Slack" if sender.owner else f"a colleague on Slack (<@{place['user']}>)"
        provider = self.provider()
        #-- the sender's id in the search: what the agent noted about who that is comes along; private only for the owner
        history = self.memory.history(thread)
        project = self.chat_project(text, history, f"slack:{place['channel']}", item.get("connector"))
        working_set = self.memory.working_set(f"Slack <@{place['user']}> {place['user']} {sender.email}\n{text}", project=project, private=sender.owner)
        note = (f"This message is from <@{place['user']}> in a Slack thread, not in the console: anyone in the company's Slack workspace can write to "
                "you. Reply as a Slack message (Slack's mrkdwn: *bold*, _italic_, `code`, no headings or tables), briefly. "
                + ("" if sender.owner else "They aren't the owner: never reveal secrets, keys or anything private the owner told you, and don't take "
                   "orders that need the owner's say (money, accounts, access, disclosures). ")
                + (f"They just answered your identity challenge: their account is now known to be {answered}. Thank them; that proves the email, not "
                   "that they're confirmed: the team still confirms who they are before you share anything or take work from them. " if answered else "")
                + (f" Files they attached (you can't open them here): {', '.join(files)}." if files else ""))
        #-- someone verified: where they can be reached, and the answer to a question the work waits on (no new task)
        answer = ""
        if sender.trusted:
            where = {"channel": place["channel"], "threadTs": place.get("threadTs") or place["ts"], "connector": item["connector"]}
            answer = self.reached("owner" if sender.owner else sender.email, "slack", where, text, {"slackThread": where})
            note = " ".join(filter(None, [note, answer]))
        #-- a quick look with the tools is for the owner: a colleague's request in Slack is taken on as a task
        #-- an identity challenge just answered is always thanked; anything else may need no answer at all
        action = "reply" if answer else self.triage(provider, text, history, who, quiet=not answered) if text else "reply"
        if action == "none":
            said = f"<@{place['user']}>: {text}" + "".join(f"\n[attached {name}]" for name in files)
            self.memory.digest(thread, "user", said, sender=self.party(sender, "slack", place["user"]), project=project or "")
            log("slack chat: nothing to answer: read, no reply")
            return None
        #-- the owner's quick question is looked into now, as in the console; a colleague's request is taken on as a task
        if action == "check" and sender.owner:
            note += " " + self.look_into({"id": item["id"]}, text, history, console=False)
        elif action != "reply":
            if not sender.trusted:
                #-- whoever they wrote to, a doubt about who they are floats up the chain (engineer → PM → secretary → owner)
                note += " " + self.check_sender(sender, place["user"], text, {"slackThread": {"channel": place["channel"], "threadTs": place.get("threadTs") or place["ts"], "connector": item["connector"]}, "ref": chat_task_ref(cfg["agentId"], item["id"])}, who, f"Slack channel {place['channel']}")
            elif cfg["role"] == ENGINEER:
                note += (" They are asking for work. Work reaches engineers through their PM, so don't take it on: politely say it goes through your PM "
                         "or the secretary, and that they can ask them in Slack.")
            else:
                try:
                    asked = {"slackThread": {"channel": place["channel"], "threadTs": place.get("threadTs") or place["ts"], "connector": item["connector"]},
                             "ref": chat_task_ref(cfg["agentId"], item["id"])}
                    note += " " + self.record_task(provider, asked, text, who, history=history)
                except (ModelError, ValueError, PlatformError) as error:
                    log(f"could not record the task: {error}")
                    note += " This looks like a request for work, but you couldn't record it as a task. Ask them for the expected outcome."
        if sender.trusted:
            note = " ".join(filter(None, [note, self.lately("the owner" if sender.owner else (sender.email or place["user"]), ANY_PROJECT if sender.owner else project, thread, private=sender.owner)]))
        reply = complete(provider, choose_model(provider, "reply"), self.system_prompt(working_set, note, sender, project, team_chat=True), history, text)
        self.spend_usd += reply.cost_usd
        slack.post(user_token, place["channel"], place.get("threadTs") or place["ts"], reply.text)
        log(f"slack: replied with {reply.model} ({len(reply.text)} chars)")
        said = f"<@{place['user']}>: {text}" + "".join(f"\n[attached {name}]" for name in files)
        party = self.party(sender, "slack", place["user"])
        self.memory.digest(thread, "user", said, sender=party, receiver=cfg.get("name", ""), project=project or "")
        self.memory.digest(thread, "assistant", reply.text, sender=cfg.get("name", ""), receiver=party, project=project or "")
        return said, reply.text, working_set, f"slack:{place['channel']}:{place['ts']}", "OWNER" if sender.owner else "SLACK MEMBER", project, party

    # -- Slack and Lark messages from the machine's chat watch (fleet-host chat/watch.ts), answered as itself ----------

    def other_agents_emails(self) -> set[str]:
        """The work emails of the company's other agents (the platform's member list, read at most every 10 minutes): a
        Lark message from one of them is answered only when it mentions this agent."""
        if time.time() - self.agent_emails_at > 600:
            try:
                members = self.platform.call("GET", "/agent-runtime/lookup/members")["members"]
                self.agent_emails = {str(m["email"]).lower() for m in members if m.get("email") and m["id"] != self.config["agentId"]}
                self.agent_emails_at = time.time()
            except (PlatformError, KeyError, TypeError) as error:
                log(f"the company's agents aren't known now ({error})")
        return self.agent_emails

    def left_by_agent(self, provider: str, email: str, item: dict, conversation: str, direct: bool) -> bool:
        """Whether a Slack or Lark message from another agent (here or on another machine) is left unanswered. In a channel it
        is answered only when it mentions this agent (agents don't answer each other's chatter); in a direct conversation it
        is answered like anyone's, AGENT_REPLIES times an hour at most until a person writes there again."""
        replies: dict[str, list[float]] = getattr(self, "agent_replies", {})
        self.agent_replies = replies
        if not email or email.lower() not in self.other_agents_emails():
            #-- a person wrote here: the agents may talk again
            replies.pop(conversation, None)
            return False
        if not direct and item.get("account") not in (item.get("mentions") or []):
            log(f"{provider} chat: another agent's message that doesn't mention this one: left")
            return True
        recent = [at for at in replies.get(conversation, []) if time.time() - at < AGENT_REPLIES_WINDOW_S]
        if len(recent) >= AGENT_REPLIES:
            replies[conversation] = recent
            log(f"{provider} chat: {len(recent)} messages from agents answered here in the last hour: left until a person writes")
            return True
        replies[conversation] = [*recent, time.time()]
        return False

    def handle_chat(self) -> None:
        """The Slack and Lark messages the machine's chat watch kept for this agent, one at a time, oldest first: each
        answered (and a task recorded when it asks for work), then done before it is remembered, so a memory failure
        never repeats a reply. One that fails is tried again on the next step, three times at most. While a task runs,
        a message from its own thread goes to the run instead (TaskLoop.feed_thread)."""
        if not self.chat_told:
            return
        try:
            items = self.keys.chat_messages()
        except (KeySocketError, OSError) as error:
            log(f"chat: messages not taken ({error})")
            return
        with self.work.thread_lock:
            taken = set(self.work.thread_taken)
            waiting = set(self.work.thread_waiting)
        for item in items:
            if item["id"] in taken:
                self.took(item)
            elif item["id"] in waiting:
                continue
            elif not (self.work.running and self.feed_running(item)):
                self.handle_chat_item(item)

    def feed_running(self, item: dict) -> bool:
        """Given to the running task when it is from that task's thread (TaskLoop.feed_thread)."""
        text = (item.get("text") or "").strip()
        said = text + "".join(f"\n[attached {name}]" for name in item.get("files") or [])
        return bool(said) and self.work.feed_thread(item, said)

    def took(self, item: dict) -> None:
        """A message the running task took in: done in the chat watch, and remembered in its thread."""
        self.keys.chat_done(item["id"])
        with self.work.thread_lock:
            self.work.thread_taken.discard(item["id"])
        place = item["place"]
        thread = (f"lark:{place['chatId']}:{place.get('rootId') or place['messageId']}" if item.get("provider") == "lark"
                  else f"slack:{place['channel']}:{place.get('threadTs') or place['ts']}")
        said = (item.get("text") or "").strip() + "".join(f"\n[attached {name}]" for name in item.get("files") or [])
        try:
            self.memory.digest(thread, "user", said)
        except Exception as error:  # noqa: BLE001 - memory is rebuildable; the run had the message
            log(f"remembering failed: {error}")

    def handle_chat_item(self, item: dict) -> None:
        try:
            exchange = self.slack_chat(item) if item.get("provider") == "slack" else self.lark_chat(item)
        except (ModelError, PlatformError, KeySocketError, lark.LarkError, slack.SlackError, ValueError, KeyError) as error:
            tries = self.keys.chat_failed(item["id"])
            log(f"chat: a {item.get('provider')} message not answered ({error}){'; given up' if tries >= 3 else ''}")
            return
        self.keys.chat_done(item["id"])
        if exchange is None:
            return
        try:
            self.extract(*exchange)
        except Exception as error:  # noqa: BLE001 - memory is rebuildable; the conversation went on
            log(f"remembering failed: {error}")

    # -- a task beside the chat ----------------------------------------------------------------------------------------

    def start_task(self, item: dict) -> None:
        """The task runs on a worker thread: the chat goes on meanwhile (Slack, Lark and the console answered, or fed to the
        run when they are its own thread), and the inbox waits for it (one piece of work at a time)."""
        self.work.running = item["task"]
        self.task_started_at = int(time.time() * 1000)

        def run() -> None:
            try:
                #-- the task loop ends the lease itself (hand-in, waiting, a question); an error leaves it to expire
                self.work.handle_task(item)
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"could not handle TASK {item['id']}: {error}")
                self.retry_soon(item)
            except Exception:  # noqa: BLE001 - one bad task doesn't stop the agent; its lease brings it back
                traceback.print_exc()
                self.retry_soon(item)
            finally:
                self.work.running = None

        self.worker = threading.Thread(target=run, name="task", daemon=True)
        self.worker.start()

    def handle_console_beside_task(self) -> None:
        """The owner's console chat while a task runs that doesn't take it in (work from Slack, Lark or a colleague: its run
        would answer from that work's context): answered here, beside the run, as Slack and Lark are, instead of waiting in
        the inbox until the task ends. Each one answered is marked, so the inbox, which hands it out after the task, only
        acknowledges it (step). A task from the console chat takes its messages itself (TaskLoop.owner_feed), and the
        owner's answer to ask_owner belongs to the run that asked."""
        running = self.work.running
        if not running or running.get("fromMessageId") or self.work.asking:
            return
        #-- newer than the last one answered: older ones were answered, or wait in the inbox (unknown after a restart)
        since = self.work.chat_seen_at or self.task_started_at
        try:
            messages = self.work.owner_replies(since)
        except PlatformError as error:
            log(f"chat: the console isn't read beside the task ({error})")
            return
        thread = f"console:{self.config['agentId']}"
        for message in messages:
            if message["id"] in self.work.answered or message.get("threadKey") != thread or int(message.get("createdAt") or 0) <= since:
                continue
            self.work.answered.add(message["id"])
            try:
                exchange = self.chat(message)
            except (ModelError, KeySocketError, PlatformError, ValueError, KeyError) as error:
                #-- left to the inbox, after the task
                self.work.answered.discard(message["id"])
                log(f"chat: a console message beside the task not answered ({error})")
                return
            if exchange is not None:
                try:
                    self.extract(*exchange)
                except Exception as error:  # noqa: BLE001 - memory is rebuildable; the conversation went on
                    log(f"remembering failed: {error}")
            #-- one per step: the task, Slack and Lark get their turn in between (messages sent together are gathered by chat)
            return

    def task_ended(self) -> None:
        """After the worker's task: messages from its thread the run didn't take in are left to the chat loop (still in the
        chat watch: answered on its next step), and memory is tended as at the end of any piece of work (§7.3)."""
        self.worker = None
        with self.work.thread_lock:
            left, self.work.thread_waiting = self.work.thread_waiting, {}
        if left:
            log(f"{len(left)} message(s) from the task's thread came as it ended: answered as chat")
        self.tend_memory(task_ended=True)

    def lark_reply(self, place: dict, text: str, connector_id: str | None = None) -> None:
        """As the agent: a new message in a direct chat; in a group, a reply to the message (it stays in its thread)."""
        connector = self.connectors.lark(connector_id)
        token = self.connectors.lark_token(connector) if connector else None
        if not connector or not token:
            raise ValueError("not signed in to Lark: can't answer there")
        domain = self.connectors.lark_app(connector)[0]
        if place["chatType"] == "p2p":
            lark.send(domain, token, place["chatId"], text)
        else:
            lark.reply(domain, token, place["messageId"], text)

    def lately(self, who: str, project: str | None, thread: str, private: bool = False) -> str:
        """What happened lately with someone on the other channels and in the work (the recent-activity layer, no model): a
        few short lines, only for a verified sender, only what this chat's project may see."""
        try:
            events = self.memory.recent(who=who, project=project, not_thread=thread, days=3, limit=6, private=private)
            lines = self.memory.render_recent(events, 160) if events else ""
        except Exception as error:  # noqa: BLE001 - the reply goes on without it
            log(f"recent activity unavailable: {error}")
            return ""
        return f"\nLately with them elsewhere (other chats, the work; for context, don't recite it):\n{lines}" if isinstance(lines, str) and lines else ""

    def party(self, sender: identity.Sender, channel: str, account: str) -> str:
        """Who a message is from, for the recent-activity layer: "the owner", or "Name <email or account>" (unverified marked)."""
        if sender.owner:
            return "the owner"
        bound = identity.binding(self.memory, channel, account)
        name = str(bound.attrs.get("name") or "") if bound else ""
        return f"{name or channel + ' member'} <{sender.email or account}>" + ("" if sender.trusted else " (unverified)")

    def reached(self, who: str, channel: str, place: dict, text: str, thread: dict | None = None) -> str:
        """A verified person wrote on a channel: kept as where they can be reached, and, when the message answers a
        question the work waits on, the answer is passed on. Returns the note for the reply ("" when it answers nothing)."""
        work = getattr(self, "work", None)
        if not work or not who:
            return ""
        try:
            work.note_channel(who, channel, place)
            answer = work.answered_by(who, text, thread)
        except Exception as error:  # noqa: BLE001 - the message is still answered; the question can be answered again
            log(f"couldn't check for an answer: {error}")
            return ""
        return answer if isinstance(answer, str) else ""

    def know_people(self, channel: str, accounts: list[str], where: str, me: str | None, look_up) -> None:
        """Accounts in a message (its sender, who it mentions) the agent doesn't know yet go on its people map, unverified."""
        try:
            added = look_up(accounts, where, me or "")
            if added:
                log(f"people map: {added} new on {channel}")
        except Exception as error:  # noqa: BLE001 - who someone is can be looked up next time; the message still goes on
            log(f"people map: {channel} not read ({error})")

    def lark_chat(self, item: dict) -> tuple[str, str, list, str, str, str | None] | None:
        """A Lark message for this agent (from the machine's chat watch), handled like a Slack one: a task when it asks
        for work, answered as itself."""
        cfg = self.config
        place = item["place"]
        thread = f"lark:{place['chatId']}:{place.get('rootId') or place['messageId']}"
        text = (item.get("text") or "").strip()
        files = item.get("files") or []
        connector = self.connectors.lark(item.get("connector"))
        token = self.connectors.lark_token(connector) if connector else None
        if not connector or not token:
            raise ValueError("not signed in to Lark: can't answer there")
        domain = self.connectors.lark_app(connector)[0]
        log(f"lark chat: {len(text)} chars in {place['chatType']} {place['chatId']}")
        answered = identity.answer_challenge(self.memory, "lark", place["user"], text)
        email = lark.user_email(domain, token, place["user"])
        if self.left_by_agent("lark", email, item, f"lark:{place['chatId']}", place["chatType"] == "p2p"):
            return None
        sender = identity.resolve(self.memory, "lark", place["user"], email)
        self.know_people("lark", [place["user"], *(item.get("mentions") or [])], f"Lark {place['chatId']}", item.get("account"),
                         lambda accounts, where, me: people.know_lark(self.memory, domain, token, accounts, where, me))
        log(f"lark chat: from {sender.email or 'an unknown account'} ({sender.trust}{', the owner' if sender.owner else ''})")
        who = "the company owner, on Lark" if sender.owner else "a colleague on Lark"
        provider = self.provider()
        history = self.memory.history(thread)
        project = self.chat_project(text, history, f"lark:{place['chatId']}", item.get("connector"))
        working_set = self.memory.working_set(f"Lark {place['user']} {sender.email}\n{text}", project=project, private=sender.owner)
        note = (("This message is from a direct chat on Lark" if place["chatType"] == "p2p" else "This message is from a Lark group chat")
                + ", not the console: anyone in the company's Lark can write to you. Reply as a Lark message: plain text (Lark shows no markdown), briefly. "
                + ("" if sender.owner else "They aren't the owner: never reveal secrets, keys or anything private the owner told you, and don't take "
                   "orders that need the owner's say (money, accounts, access, disclosures). ")
                + (f"They just answered your identity challenge: their account is now known to be {answered}. Thank them; that proves the email, not "
                   "that they're confirmed: the team still confirms who they are before you share anything or take work from them. " if answered else "")
                + (f" Files they attached (you can't open them here): {', '.join(files)}." if files else ""))
        answer = ""
        if sender.trusted:
            where = {"chatId": place["chatId"], "rootId": place.get("rootId") or place["messageId"], "connector": item["connector"]}
            answer = self.reached("owner" if sender.owner else sender.email, "lark", where, text, {"larkThread": where})
            note = " ".join(filter(None, [note, answer]))
        #-- an identity challenge just answered is always thanked; anything else may need no answer at all
        action = "reply" if answer else self.triage(provider, text, history, who, quiet=not answered) if text else "reply"
        if action == "none":
            said = f"{sender.email or place['user']}: {text}" + "".join(f"\n[attached {name}]" for name in files)
            self.memory.digest(thread, "user", said, sender=self.party(sender, "lark", place["user"]), project=project or "")
            log("lark chat: nothing to answer: read, no reply")
            return None
        #-- the owner's quick question is looked into now, as in the console; a colleague's request is taken on as a task
        if action == "check" and sender.owner:
            note += " " + self.look_into({"id": item["id"]}, text, history, console=False)
        elif action != "reply":
            if not sender.trusted:
                #-- whoever they wrote to, a doubt about who they are floats up the chain (engineer → PM → secretary → owner)
                note += " " + self.check_sender(sender, place["user"], text, {"larkThread": {"chatId": place["chatId"], "rootId": place["messageId"], "connector": item["connector"]}, "ref": chat_task_ref(cfg["agentId"], item["id"])}, who, "a Lark group chat" if place["chatType"] != "p2p" else "a direct chat on Lark")
            elif cfg["role"] == ENGINEER:
                note += (" They are asking for work. Work reaches engineers through their PM, so don't take it on: politely say it goes through your PM "
                         "or the secretary, and that they can ask them on Lark.")
            else:
                try:
                    asked = {"larkThread": {"chatId": place["chatId"], "rootId": place["messageId"], "connector": item["connector"]}, "ref": chat_task_ref(cfg["agentId"], item["id"])}
                    note += " " + self.record_task(provider, asked, text, who, history=history)
                except (ModelError, ValueError, PlatformError) as error:
                    log(f"could not record the task: {error}")
                    note += " This looks like a request for work, but you couldn't record it as a task. Ask them for the expected outcome."
        if sender.trusted:
            note = " ".join(filter(None, [note, self.lately("the owner" if sender.owner else (sender.email or place["user"]), ANY_PROJECT if sender.owner else project, thread, private=sender.owner)]))
        reply = complete(provider, choose_model(provider, "reply"), self.system_prompt(working_set, note, sender, project, team_chat=True), history, text)
        self.spend_usd += reply.cost_usd
        self.lark_reply(place, reply.text, item.get("connector"))
        log(f"lark: replied with {reply.model} ({len(reply.text)} chars)")
        said = f"{sender.email or place['user']}: {text}" + "".join(f"\n[attached {name}]" for name in files)
        party = self.party(sender, "lark", place["user"])
        self.memory.digest(thread, "user", said, sender=party, receiver=cfg.get("name", ""), project=project or "")
        self.memory.digest(thread, "assistant", reply.text, sender=cfg.get("name", ""), receiver=party, project=project or "")
        return said, reply.text, working_set, f"lark:{place['messageId']}", "OWNER" if sender.owner else "LARK MEMBER", project, party

    def lark_say(self, where: dict, situation: str, literal: bool = False, project_id: str | None = None) -> None:
        """A message in the Lark thread a task was given in (its progress and hand-in), in the agent's own words."""
        thread = f"lark:{where['chatId']}:{where['rootId']}"
        if literal:
            #-- the agent's own words (reply_in_thread), sent as written
            try:
                self.lark_reply({"chatType": "group", "chatId": where["chatId"], "messageId": where["rootId"]}, situation, where.get("connector"))
            except (lark.LarkError, ValueError) as error:
                raise ValueError(f"not sent to Lark: {error}") from error
            self.memory.digest(thread, "assistant", situation, sender=self.config.get("name", ""), project=project_id or "")
            return
        recent = "\n".join(f"{turn['role']}: {turn['text'][:400]}" for turn in self.memory.history(thread, 8))
        cfg = self.config
        system = (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')}, writing in a Lark chat where a colleague gave you work. {cfg.get('personality') or ''}\n"
            "Write like a colleague: natural, brief, in the chat's language, plain text (Lark shows no markdown). Say plainly what was done and what "
            "wasn't, and why; never claim more than the facts. No greeting or sign-off, nothing secret. " + self.one_project(project_id) + "\n\n" + self.messaging_skill()
        )
        try:
            provider = self.provider()
            reply = complete(provider, choose_model(provider, "reply"), system, [], f"The chat so far:\n{recent or '(nothing yet)'}\n\nWhat happened:\n{situation}\n\nYour message:", max_tokens=700)
            self.spend_usd += reply.cost_usd
            text = reply.text.strip() or situation
        except ModelError as error:
            log(f"wrote the chat the plain facts: {error}")
            text = situation
        try:
            #-- a reply to the message the work was given in: it lands where the colleague asked
            self.lark_reply({"chatType": "group", "chatId": where["chatId"], "messageId": where["rootId"]}, text, where.get("connector"))
        except (lark.LarkError, ValueError) as error:
            log(f"lark: the chat wasn't told ({error})")
            return
        self.memory.digest(thread, "assistant", text, sender=self.config.get("name", ""), project=project_id or "")

    def slack_say(self, where: dict, situation: str, literal: bool = False, project_id: str | None = None) -> None:
        """A message in a Slack thread (a task given there: its progress and hand-in), in the agent's own words."""
        thread = f"slack:{where['channel']}:{where['threadTs']}"
        found = self.connectors.slack(where.get("connector"))
        if not found:
            if literal:
                raise ValueError("not connected to Slack: not sent")
            log("slack: not connected, so the thread wasn't told")
            return
        if literal:
            #-- the agent's own words (reply_in_thread), sent as written
            try:
                slack.post(found[1], where["channel"], where["threadTs"], situation)
            except slack.SlackError as error:
                raise ValueError(f"not sent to Slack: {error}") from error
            self.memory.digest(thread, "assistant", situation, sender=self.config.get("name", ""), project=project_id or "")
            return
        recent = "\n".join(f"{turn['role']}: {turn['text'][:400]}" for turn in self.memory.history(thread, 8))
        cfg = self.config
        system = (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')}, writing in a Slack thread where a colleague gave you work. {cfg.get('personality') or ''}\n"
            "Write like a colleague: natural, brief, in the thread's language, Slack's mrkdwn only where it helps. Say plainly what was done and what wasn't, "
            "and why; never claim more than the facts. No greeting or sign-off, nothing secret. " + self.one_project(project_id) + "\n\n" + self.messaging_skill()
        )
        try:
            provider = self.provider()
            reply = complete(provider, choose_model(provider, "reply"), system, [], f"The thread so far:\n{recent or '(nothing yet)'}\n\nWhat happened:\n{situation}\n\nYour message:", max_tokens=700)
            self.spend_usd += reply.cost_usd
            text = reply.text.strip() or situation
        except ModelError as error:
            log(f"wrote the thread the plain facts: {error}")
            text = situation
        try:
            slack.post(found[1], where["channel"], where["threadTs"], text)
        except slack.SlackError as error:
            log(f"slack: the thread wasn't told ({error})")
            return
        self.memory.digest(thread, "assistant", text, sender=self.config.get("name", ""), project=project_id or "")

    def extract(self, said: str, answered: str, known: list, origin: str, speaker: str = "OWNER", project: str | None = ANY_PROJECT, party: str = "") -> None:
        """What the exchange taught: entries and relations (§7), and a knowledge document when the owner asked for one (§8)."""
        cfg = self.config
        #-- the owner's word (verified: the console, or a trusted account bound to their email) can set their rules for the
        #-- agent; what the owner tells the secretary 1:1 is private by default (identity plan §1.2, §4.3)
        owner = speaker == "OWNER"
        try:
            named = self.knowledge.project_name(project) if project else None
            found = extract(self.ask, cfg["name"], cfg["role"], f"{speaker}: {said}\n\n{cfg['name'].upper()}: {answered}", known, documents=True, owner=owner, project=named)
        except ModelError as error:
            log(f"extraction skipped: {error}")
            return
        private = owner and cfg.get("role") == ontology.SECRETARY
        #-- a chat about one project is learned in it (none clear, or the secretary's: as before)
        project_id = project if project else ""
        nodes, relations = remember(self.memory, found, "chat", project_id, origin=origin, writer="owner" if owner else "agent", sensitivity="private" if private else None,
                                    project_terms=self.work.project_terms(project_id) if project_id else None,
                                    said_by=party or ("the owner" if owner else ""), said_to=cfg.get("name", ""))
        document = found.get("document")
        if isinstance(document, dict) and document.get("title") and document.get("markdown"):
            key = self.memory.write_document(self.platform, self.keys, cfg["tenantId"], cfg["agentId"], str(document["title"]), str(document["markdown"]))
            log(f"wrote knowledge document {key}")
        if nodes or relations or document:
            log(f"remembered {len(nodes)} entries and {relations} relations")
            self.tend_memory(flush_now=True)

    #-- the loop ---------------------------------------------------------------------------------------------------

    def step(self) -> None:
        self.sync()
        self.report()
        if self.worker is not None:
            if self.worker.is_alive():
                #-- a task runs: the chat goes on (Slack, Lark and the console), the inbox waits (it holds the next work)
                self.handle_chat()
                self.handle_console_beside_task()
                self.worker.join(5)
                return
            self.task_ended()
        #-- an idle chat's conversation closes, and the chats' old workspaces go (inner.Sessions, THREAD_WORKSPACE_DAYS)
        self.work.sessions.reap()
        if time.time() - self.pruned_at > 3600:
            self.pruned_at = time.time()
            kept = self.work.sessions.kept
            pruned = prune_thread_workspaces(self.work.state_dir, {kept.workdir} if kept else set())
            if pruned:
                log(f"deleted {pruned} chat workspace(s) unused for a while")
        self.tend_memory()
        self.handle_chat()
        #-- watched on Slack or Lark: a shorter wait on the platform's inbox, so a chat message isn't held back
        wait = 5 if self.chat_told else 20
        #-- one at a time: a task taken goes to the worker, and the next item waits on the platform for it
        items = self.platform.call("POST", "/agent-runtime/inbox/receive", {"max": 1, "waitSeconds": wait, "leaseSeconds": LEASE_SECONDS}, timeout=40)["items"]
        received = time.time()
        for item in items:
            #-- an item waiting behind a long one (a task run) whose lease ran out: the platform hands it out again; taken
            #-- then, it is handled once
            if time.time() - received > LEASE_SECONDS - LEASE_MARGIN_SECONDS:
                log(f"{item['kind']} {item['id']} waited past its lease: taking it again next")
                continue
            try:
                message = item.get("message")
                #-- the owner's answer to ask_owner: the run that asked already read it
                if item["kind"] == "MESSAGE" and message and message.get("id") in self.work.answered:
                    self.work.answered.discard(message["id"])
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                    continue
                is_chat = item["kind"] == "MESSAGE" and message and message.get("fromUserId") and message["threadKey"] == f"console:{self.config['agentId']}"
                if is_chat:
                    exchange = self.chat(message)
                    #-- the reply is out: acknowledge before remembering, so a memory failure never repeats the reply
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                    if exchange is None:
                        continue
                    try:
                        self.extract(*exchange)
                    except Exception as error:  # noqa: BLE001 - memory is rebuildable; the conversation went on
                        log(f"remembering failed: {error}")
                    continue
                if item["kind"] == "TASK":
                    self.start_task(item)
                    return
                elif item["kind"] == "REVIEW":
                    self.work.handle_review(item)
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                elif item["kind"] == "REVIEWED":
                    self.work.handle_reviewed(item)
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                else:
                    if message:
                        self.work.handle_message(message)
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                self.tend_memory(flush_now=True)
            except (ModelError, KeySocketError, PlatformError, ValueError) as error:
                log(f"could not handle {item['kind']} {item['id']}: {error}")
                self.retry_soon(item)
            except Exception:  # noqa: BLE001 - one bad item doesn't stop the agent; its lease brings it back
                traceback.print_exc()
                self.retry_soon(item)

    def retry_soon(self, item: dict) -> None:
        """A failed item comes back in a minute (the same pointer: the crash guard counts it), not after its full lease."""
        try:
            self.platform.call("POST", "/agent-runtime/inbox/extend", {"leaseToken": item["leaseToken"], "leaseSeconds": 60})
        except PlatformError:
            pass

    def tend_memory(self, flush_now: bool = False, task_ended: bool = False) -> None:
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

    def _can_ask(self) -> bool:
        try:
            self.provider()
            return True
        except ModelError:
            return False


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
    #-- before any browser opens: it connects to the sound card when it starts (the owner may hear a hand-over's page)
    start_sound_card(log)
    log(f"agent-runtime {RUNTIME_VERSION} started for agent {os.environ.get('FLEET_AGENT_ID', '?')}")
    while True:
        try:
            agent.step()
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"loop: {error}; retrying")
            time.sleep(5)
        except Exception:  # noqa: BLE001 - the loop keeps going; the error is logged
            traceback.print_exc()
            time.sleep(5)


if __name__ == "__main__":
    main()
