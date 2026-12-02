"""The agent's runtime (design/agent-runtime-plan.md §4): runs in the agent's container, beside fleet-host's key socket.

The loop: config and skills, the company's AI key from its secret card, the inbox with leases, the console chat (replies
sealed for the owner), tasks (tasks.py), and memory (memory.py): restored from the company's storage on a new computer,
learned from every conversation and piece of work, flushed every few minutes and at checkpoints, compacted and
snapshotted at the end of a task, daily, or when its op log grows.
"""

from __future__ import annotations

import base64
import os
import sys
import time
import traceback

from . import __version__
from .connectors import Connectors
from .fleet import KeySocket, KeySocketError
from .embedding import LOCAL_MODEL, Embedder, EmbedError, LocalEmbedder, ProviderEmbedder
from .knowledge import Knowledge
from .learning import extract, remember
from .llm import Attachment, ModelError, Provider, choose_model, complete, complete_json
from .memory import Memory, MemoryLocked
from .platform import Platform, PlatformError
from .tasks import ENGINEER, TaskLoop, check_task_content, new_ref, task_context

CONFIG_EVERY_S = 300
STATUS_EVERY_S = 300
#-- memory: ops go out at least this often (and at checkpoints); a restore that waits for its hand-over is retried
FLUSH_EVERY_S = 180
RESTORE_EVERY_S = 60


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def relay_context(tenant_id: str, thread_key: str, dedupe_key: str) -> str:
    return f"{tenant_id}/relay/{thread_key}/{dedupe_key}"


def provider_context(tenant_id: str, type: str) -> str:
    return f"{tenant_id}/ai-provider/{type}"


def skill_context(tenant_id: str, skill_id: str, version: int) -> str:
    return f"{tenant_id}/skill/{skill_id}/{version}"


def mailbox_context(tenant_id: str, email: str) -> str:
    return f"{tenant_id}/agent-mailbox/{email.strip().lower()}"


#-- the agent's local secret store: files only its container reads, outside every workspace (never in memory, chat or
#-- hand-ins; what a run records has these values masked out)
MAILBOX_PASSWORD = "mailbox-password"
#-- the version and the build it came from (the image's commit, baked in by CI), e.g. 0.1.0+7df4846
RUNTIME_VERSION = (__version__ + (f"+{os.environ['FLEET_RUNTIME_BUILD']}" if os.environ.get("FLEET_RUNTIME_BUILD") else ""))[:32]
SECRET_MAX = 4096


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
        self.connectors = Connectors(state_dir, log)
        self.secrets_dir = os.path.join(state_dir, "secrets")
        self.mailbox: str | None = None
        self.work = TaskLoop(self.platform, keys, self.memory, state_dir, self, log)
        self.knowledge = Knowledge(state_dir, self.memory, log)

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
            except (PlatformError, KeySocketError, OSError) as error:
                log(f"knowledge not synced: {error}")
        self.config = config
        self.config_at = time.time()
        try:
            #-- the connectors offered now (approval, access, projects); a change in any reaches this sync through the version
            self.connectors.sync(self.platform, self.keys.open_json, config["tenantId"], config.get("connectorsVersion"))
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"connectors not synced: {error}")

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

    def system_prompt(self, working_set: list, note: str = "") -> str:
        cfg = self.config
        skills = "\n".join(f"- {s['name']}: {s.get('description', '')}" for s in self.skills)
        remembered = self.memory.render(working_set) or "- (nothing relevant yet)"
        personality = cfg.get("personality") or ""
        return (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')} working for your company through Agent Fleet. "
            f"Your work email is {cfg.get('email', '')}.\n{personality}\n\n"
            "When you work on a task you have your own computer: a terminal (install what you need, run scripts), a browser, and your mailbox "
            "(its password is in your local secret store). In this chat you only talk, with no tools: work happens as a task. Only say you've taken "
            "something on when the note about this message says it was recorded as a task; never claim to have checked, sent or done something here.\n\n"
            "You are chatting with the company owner in the Agent Fleet console. Answer in the owner's language, briefly and concretely. "
            "You can read attached images, PDFs, spreadsheets and CSV files. Never reveal secrets or keys. If something needs a person, say what and why. "
            "Your memory is updated from this conversation after each reply. When the owner asks you to write something down or keep a document, "
            "write it in your reply: it is then saved as a knowledge document in the company's storage, so say that it is kept.\n\n"
            f"Your skills:\n{skills}\n\nWhat you know of the company (from the platform, current):\n{self.knowledge.describe()}\n\n"
            f"What you remember that may be relevant:\n{remembered}"
            + (f"\n\nAbout this message: {note}" if note else "")
        )

    #-- triage (design/task-loop-plan.md §7.1): is the owner asking for work? -------------------------------------------

    def triage(self, provider: Provider, text: str, history: list[dict]) -> str:
        recent = "\n".join(f"{turn['role']}: {turn['text'][:300]}" for turn in history[-4:])
        prompt = (
            f"Recent chat:\n{recent or '(none)'}\n\nThe owner now says:\n{text[:3000]}\n\n"
            "Is the owner asking for work: an outcome that takes doing (something built, written, changed, set up, organised, sent, or found out by "
            "using an account, a mailbox, a website or a tool) rather than an answer from what you already know, an opinion, a confirmation or small talk? "
            "A reply that only answers your own question is not new work. "
            'Answer {"action": "task" | "reply", "confidence": 0.0-1.0}'
        )
        try:
            decided, cost = complete_json(provider, choose_model(provider, "triage"), "You classify messages for an AI teammate.", prompt, max_tokens=200)
        except ModelError as error:
            log(f"triage failed, replying: {error}")
            return "reply"
        self.spend_usd += cost
        return "task" if decided.get("action") == "task" and float(decided.get("confidence") or 0) >= 0.6 else "reply"

    def record_task(self, provider: Provider, message: dict, text: str) -> str:
        """The owner's request as a task with the owner as giver; returns a note for the reply."""
        prompt = (
            f"The company owner asked you:\n{text[:4000]}\n\nWrite it as a task description: a one-line summary of what to do, and a list of "
            "verifiable expected outcomes (each one checkable by someone else without asking you), plus context. Keep the owner's own requirements; "
            "do not invent scope. Answer {\"summary\": \"...\", \"outcome\": [\"...\"], \"context\": \"...\", \"deadline_days\": number or null}"
        )
        drafted, cost = complete_json(provider, choose_model(provider, "work"), self.work.system("delegation"), prompt, max_tokens=1500)
        self.spend_usd += cost
        content = check_task_content(drafted)
        ref = new_ref()
        days = drafted.get("deadline_days")
        project = next((m["manages"][0] for m in self.work.team()["members"] if m["id"] == self.config["agentId"] and m["manages"]), None)
        task = self.platform.call("POST", "/agent-runtime/tasks", {
            "ref": ref, "kind": "WORK", "fromMessageId": message["id"],
            **({"deadline": int(time.time() * 1000 + float(days) * 86400_000)} if isinstance(days, (int, float)) and days > 0 else {}),
            **({"projectId": project} if project else {}),
            "content": self.keys.seal_json(content, task_context(self.config["tenantId"], ref, "content")),
        })
        log(f"recorded the owner's request as task {task['id']} ({task.get('level')})")
        outcome = "; ".join(content["outcome"])
        return f"You have recorded this as a task given by the owner: \"{content['summary']}\". Expected outcome: {outcome}. Acknowledge briefly, list the expected outcome, and say you'll report back here. Don't do the work in this reply."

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

    def chat(self, message: dict) -> tuple[str, str, list, str]:
        """Replies to the owner; returns what was said, the reply, the memory it used and where it was said (for extract)."""
        cfg = self.config
        tenant_id = cfg["tenantId"]
        thread = message["threadKey"]
        content = self.keys.open_json(message["envelope"], relay_context(tenant_id, thread, message["dedupeKey"]))
        text = (content.get("text") or "").strip()
        files = content.get("files") or []
        log(f"chat: {len(text)} chars, {len(files)} files")

        provider = self.provider()
        working_set = self.memory.working_set(text + " " + " ".join(f["name"] for f in files))
        history = self.memory.history(thread)
        attachments = self.files_for_model(files)
        note = ""
        if text and self.triage(provider, text, history) == "task":
            if cfg["role"] == ENGINEER:
                note = ("This is a request for work. Work reaches engineers through their PM, so don't take it on: politely push back, say it goes through "
                        "your PM or the secretary, and offer to pass it on to your PM if the owner agrees.")
            else:
                try:
                    note = self.record_task(provider, message, text)
                except (ModelError, ValueError, PlatformError) as error:
                    log(f"could not record the task: {error}")
                    note = "This looks like a request for work, but you couldn't record it as a task. Ask the owner for the expected outcome."
        reply = complete(provider, choose_model(provider, "reply"), self.system_prompt(working_set, note), history, text, attachments)
        self.spend_usd += reply.cost_usd

        dedupe = f"reply-{message['id']}"
        envelope = self.keys.seal_json({"text": reply.text}, relay_context(tenant_id, thread, dedupe))
        self.platform.call("POST", "/agent-runtime/relay/send", {"threadKey": thread, "toAgentIds": [], "toOwner": True, "dedupeKey": dedupe, "envelope": envelope})
        log(f"replied with {reply.model} ({len(reply.text)} chars)")

        said = text + "".join(f"\n[attached {f['name']}]" for f in files)
        self.memory.digest(thread, "user", said)
        self.memory.digest(thread, "assistant", reply.text)
        return said, reply.text, working_set, f"chat:{message['id']}"

    def extract(self, said: str, answered: str, known: list, origin: str) -> None:
        """What the exchange taught: entries and relations (§7), and a knowledge document when the owner asked for one (§8)."""
        cfg = self.config
        try:
            found = extract(self.ask, cfg["name"], cfg["role"], f"OWNER: {said}\n\n{cfg['name'].upper()}: {answered}", known, documents=True)
        except ModelError as error:
            log(f"extraction skipped: {error}")
            return
        nodes, relations = remember(self.memory, found, "chat", origin=origin)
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
        self.tend_memory()
        items = self.platform.call("POST", "/agent-runtime/inbox/receive", {"waitSeconds": 20, "leaseSeconds": 300}, timeout=40)["items"]
        for item in items:
            try:
                message = item.get("message")
                #-- the owner's answer to ask_owner: the run that asked already read it
                if item["kind"] == "MESSAGE" and message and message.get("id") in self.work.answered:
                    self.work.answered.discard(message["id"])
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                    continue
                if item["kind"] == "MESSAGE" and message and message.get("fromUserId") and message["threadKey"] == f"console:{self.config['agentId']}":
                    exchange = self.chat(message)
                    #-- the reply is out: acknowledge before remembering, so a memory failure never repeats the reply
                    self.platform.call("POST", "/agent-runtime/inbox/ack", {"leaseToken": item["leaseToken"]})
                    try:
                        self.extract(*exchange)
                    except Exception as error:  # noqa: BLE001 - memory is rebuildable; the conversation went on
                        log(f"remembering failed: {error}")
                    continue
                if item["kind"] == "TASK":
                    #-- the task loop ends the lease itself (hand-in, waiting, a question); an error leaves it to expire
                    self.work.handle_task(item)
                    #-- the end of a piece of work: a compaction and snapshot (§7.3)
                    self.tend_memory(task_ended=True)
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
    keys = KeySocket(socket_path)
    wait_for_key(keys)
    agent = Agent(api, keys, state_dir)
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
