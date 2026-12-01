"""The agent's runtime (design/agent-runtime-plan.md §4): runs in the agent's container, beside fleet-host's key socket.

This first slice covers the console chat end to end: config and skills, the company's AI key from its secret card,
the inbox with leases, replies sealed for the owner, and memory / knowledge extraction flushed to the company's
storage. Tasks (the OpenHands inner loop) come next; a task received now is left to its lease.
"""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import traceback

from . import __version__
from .connectors import Connectors
from .fleet import KeySocket, KeySocketError
from .llm import Attachment, ModelError, Provider, choose_model, complete, complete_json
from .memory import NODE_TYPES, Memory
from .platform import Platform, PlatformError
from .tasks import ENGINEER, TaskLoop, check_task_content, new_ref, task_context

CONFIG_EVERY_S = 300
STATUS_EVERY_S = 300


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def relay_context(tenant_id: str, thread_key: str, dedupe_key: str) -> str:
    return f"{tenant_id}/relay/{thread_key}/{dedupe_key}"


def provider_context(tenant_id: str, type: str) -> str:
    return f"{tenant_id}/ai-provider/{type}"


def b64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


EXTRACT_PROMPT = """You keep the long-term memory of {name}, an AI {role} at a software company.
From the exchange below, extract only durable facts worth remembering for future work (preferences, decisions,
people and their roles, projects, systems, conventions, procedures, lessons). Skip small talk and one-off details.
Types: {types}.
If the owner asked to write something down as a document (notes, a plan, minutes, a summary to keep), also return a
document in markdown.
Answer with JSON only: {{"memories": [{{"type": "...", "title": "...", "summary": "...", "confidence": 0.0-1.0}}],
"document": null or {{"title": "...", "markdown": "..."}}}}"""


class Agent:
    def __init__(self, api: str, keys: KeySocket, state_dir: str) -> None:
        self.keys = keys
        self.platform = Platform(api, keys)
        self.memory = Memory(os.path.join(state_dir, "memory.db"))
        self.config: dict = {}
        self.skills: list[dict] = []
        self.providers: list[Provider] = []
        self.config_at = 0.0
        self.status_at = 0.0
        self.spend_usd = 0.0
        #-- a LOCAL connector's server is started by fleet-host beside this container, reached on localhost
        self.connectors = Connectors(state_dir, log, sidecar=lambda connector, credential: keys.sidecar(connector.id, credential))
        self.work = TaskLoop(self.platform, keys, self.memory, state_dir, self, log)

    #-- sync ---------------------------------------------------------------------------------------------------------

    def sync(self, force: bool = False) -> None:
        if not force and time.time() - self.config_at < CONFIG_EVERY_S:
            return
        config = self.platform.call("GET", "/agent-runtime/config")
        if config.get("version") != self.config.get("version"):
            self.skills = self.platform.call("GET", "/agent-runtime/skills")["skills"]
            self.providers = self._providers(config["tenantId"])
            log(f"config {config['version']}: {config['name']} ({config['role']}), {len(self.skills)} skills, providers {[p.type for p in self.providers]}")
        self.config = config
        self.config_at = time.time()
        try:
            #-- the connectors offered now (approval, access, projects); a change in any reaches this sync through the version
            self.connectors.sync(self.platform, self.keys.open_json, config["tenantId"], config.get("connectorsVersion"))
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"connectors not synced: {error}")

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

    def report(self) -> None:
        if time.time() - self.status_at < STATUS_EVERY_S and self.spend_usd < 0.5:
            return
        cents = int(self.spend_usd * 100)
        self.platform.call("POST", "/agent-runtime/status", {"runtimeVersion": __version__, **({"spendCents": cents} if cents else {})})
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
        remembered = "\n".join(f"- [{n.type}] {n.title}: {n.summary}" for n in working_set) or "- (nothing relevant yet)"
        personality = cfg.get("personality") or ""
        return (
            f"You are {cfg['name']}, an AI {cfg['role'].lower().replace('_', ' ')} working for your company through Agent Fleet. "
            f"Your work email is {cfg.get('email', '')}.\n{personality}\n\n"
            "You are chatting with the company owner in the Agent Fleet console. Answer in the owner's language, briefly and concretely. "
            "You can read attached images, PDFs, spreadsheets and CSV files. Never reveal secrets or keys. If something needs a person, say what and why. "
            "Your memory is updated from this conversation after each reply. When the owner asks you to write something down or keep a document, "
            "write it in your reply: it is then saved as a knowledge document in the company's storage, so say that it is kept.\n\n"
            f"Your skills:\n{skills}\n\nWhat you remember that may be relevant:\n{remembered}"
            + (f"\n\nAbout this message: {note}" if note else "")
        )

    #-- triage (design/task-loop-plan.md §7.1): is the owner asking for work? -------------------------------------------

    def triage(self, provider: Provider, text: str, history: list[dict]) -> str:
        recent = "\n".join(f"{turn['role']}: {turn['text'][:300]}" for turn in history[-4:])
        prompt = (
            f"Recent chat:\n{recent or '(none)'}\n\nThe owner now says:\n{text[:3000]}\n\n"
            "Is the owner asking for work: an outcome that takes doing (something built, written, changed, set up, organised) rather than an answer, "
            "an opinion, a confirmation or small talk? A reply that only answers your own question is not new work. "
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

    def chat(self, message: dict) -> tuple[Provider, str, str]:
        cfg = self.config
        tenant_id = cfg["tenantId"]
        thread = message["threadKey"]
        content = self.keys.open_json(message["envelope"], relay_context(tenant_id, thread, message["dedupeKey"]))
        text = (content.get("text") or "").strip()
        files = content.get("files") or []
        log(f"chat: {len(text)} chars, {len(files)} files")

        provider = self.provider()
        working_set = self.memory.search(text + " " + " ".join(f["name"] for f in files))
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
        return provider, said, reply.text

    def extract(self, provider: Provider, said: str, answered: str) -> None:
        cfg = self.config
        prompt = EXTRACT_PROMPT.format(name=cfg["name"], role=cfg["role"].lower(), types=", ".join(sorted(NODE_TYPES)))
        try:
            result = complete(provider, choose_model(provider, "extract"), prompt, [], f"OWNER: {said}\n\n{cfg['name'].upper()}: {answered}", max_tokens=2000)
            self.spend_usd += result.cost_usd
            raw = result.text[result.text.find("{") : result.text.rfind("}") + 1]
            found = json.loads(raw) if raw else {}
        except (ModelError, json.JSONDecodeError) as error:
            log(f"extraction skipped: {error}")
            return
        stored = [self.memory.upsert(m.get("type", ""), m.get("title", ""), m.get("summary", ""), float(m.get("confidence", 0.7)), "chat") for m in found.get("memories") or []]
        stored = [node for node in stored if node]
        document = found.get("document")
        if isinstance(document, dict) and document.get("title") and document.get("markdown"):
            key = self.memory.write_document(self.platform, self.keys, cfg["tenantId"], cfg["agentId"], document["title"], document["markdown"])
            log(f"wrote knowledge document {key}")
        if stored or document:
            flushed = self.memory.flush(self.platform, self.keys, cfg["tenantId"], cfg["agentId"])
            log(f"remembered {len(stored)} facts; flushed {flushed} ops")

    #-- the loop ---------------------------------------------------------------------------------------------------

    def step(self) -> None:
        self.sync()
        self.report()
        items = self.platform.call("POST", "/agent-runtime/inbox/receive", {"waitSeconds": 20, "leaseSeconds": 300}, timeout=40)["items"]
        for item in items:
            try:
                message = item.get("message")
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
                self.flush()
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

    def flush(self) -> None:
        try:
            flushed = self.memory.flush(self.platform, self.keys, self.config["tenantId"], self.config["agentId"])
            if flushed:
                log(f"flushed {flushed} memory ops")
        except (PlatformError, KeySocketError, OSError) as error:
            log(f"memory flush failed: {error}")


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
    log(f"agent-runtime {__version__} started for agent {os.environ.get('FLEET_AGENT_ID', '?')}")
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
