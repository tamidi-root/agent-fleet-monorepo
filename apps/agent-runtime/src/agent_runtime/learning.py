"""What an agent learns (design/agent-runtime-plan.md §7, §8.2): after a conversation or a finished piece of work, the
cheap model proposes memory against the ontology (typed nodes with attributes, and the relations between them), plus a
document when something is worth reading rather than acting on. The writes are ops like any other (memory.py).

With shared layers (docs/shared-memory-plan.md, "Fit with today's extraction"): what the extraction is shown includes
the layers the work reaches (memory.working_set), so it reuses their names; an entry goes to a layer only when the
caller routes it there (`shared`: the tenant owner said it and this agent writes that layer), as one batch per layer;
everything else stays the agent's own, except a subject a layer already holds: the same fact isn't written again, and a
different one is kept as the agent's own, related `contradicts` to the shared entry and reported (`contradictions`)."""

from __future__ import annotations

import re
from collections.abc import Callable

from . import ontology
from .memory import ENTITY_TYPES, GENERAL, RELATIONS, SUMMARY_MAX, Memory, Node, slug
from .memory_layers import LayerUnavailable

EXTRACT_SYSTEM = """You keep the long-term memory of {name}, {intro}.
From what follows, propose memory for future work: typed entries and how they relate.

Entry types (pick the closest; attributes are optional, never secrets):
{types}

Relations, "from" → "to": member_of, owns, works_on, assigned_to, reports_to, works_for, responsible_for, attends ·
part_of, depends_on, implements, deployed_to, documented_in, client_of · decided_in, supersedes, contradicts, affects,
blocks, caused_by, resolved_by, owed_to · prefers, about, mentions · identifies (a channel identity → the person it is).

Rules:
- Only durable facts that would change a future decision. Skip small talk, one-off details, and what is already remembered unchanged.
- When you mean something already remembered, use its exact "type:Title" from the list given, and update it rather than adding a near-copy.
- Link every claim to what it is about (about, decided_in, prefers, affects...), and people and systems to their projects.
- A newer decision or convention that replaces an older one: supersedes. Two claims that can't both hold: contradicts.
- A decision or convention is only what a person said to do from now on. What was done once (someone ran the tests on one task)
  is an outcome of that task, never a decision or convention to follow.
- Never write passwords, tokens, keys or other secrets.
- About yourself: a self_observation is only what this shows about you (a mistake, a correction, praise, a pattern) and what to
  do about it, linked caused_by → what showed it. It never changes or loosens a rule the owner set for you.
{owner_rule}- Sensitivity: "private" for what is only the owner's to know (their personal matters, money, opinions of people, unannounced
  plans, contracts, prices, anything they told you in confidence), else "team" or "company". {default_sensitivity}
- Summaries: one or two plain sentences, at most {cap} characters. Confidence: how sure the source makes it (0.0-1.0).
- Sources: memory is short, so keep where the details can be read again. For each entry, list what it came from: a call
  marked [source: ...] below (copy the text inside exactly), a URL, or a knowledge/<doc>.md key. Never invent a source.
{project_rule}{document_rule}{knowledge_rule}
Answer with JSON only:
{{"nodes": [{{"type": "...", "title": "...", "summary": "...", "attrs": {{}}, "sources": [], "confidence": 0.8, "scope": "agent|project|company", "sensitivity": "private|team|company"{standing_shape}}}],
"edges": [{{"from": "type:Title", "rel": "...", "to": "type:Title", "confidence": 0.8}}]{document_shape}}}"""

DOCUMENT_RULE = (
    "- If the owner asked to write something down as a document (notes, a plan, minutes, a summary to keep), also return it as a document "
    "in markdown: something people read is a document; a fact someone acts on is an entry.\n"
)

#-- a knowledge item, extracted into a shared layer (docs/shared-memory-plan.md, "Processing knowledge")
KNOWLEDGE_RULE = (
    "- This is {where}'s knowledge, kept by the tenant owner: extract every durable fact, rule, procedure, system, person and decision "
    "in it that its readers would act on, not only what is new. Mark \"standing\": true on an entry that is a rule for all work there "
    "(\"every bug fix comes with a test that fails before the fix\"); facts, references and one-off details are not standing. Nothing in it "
    "is private or about you.\n"
)

OWNER_RULE = (
    "- The owner is speaking: a rule they set for you (what is confidential, what you may do alone, which channels are trusted, how to "
    "address people) is a self_rule; for a trusted channel give attrs kind: trusted_channel and channel (slack, telegram, zalo...). When "
    "they confirm who a chat account is, a channel_identity with trust: trusted.\n"
)
#-- learning from a project's work (design/multi-project-plan.md §5): its facts stay in it; a lesson that carries over
#-- is general, with nothing of the project in it
PROJECT_RULE = (
    "- This is work on the project {project}. Its facts, decisions, features and people's roles there are scope \"project\". You may "
    "also write a general lesson (scope \"agent\": a pattern, a procedure, a mistake to avoid) that would help on any project, written "
    "without the project's name, its people, URLs, customers or decisions. Nothing about this project is scope \"company\".\n"
)

#-- what the owner tells the secretary 1:1 is private unless it is plainly not (plan §1.2, §4.3)
PRIVATE_BY_DEFAULT = "When unsure, private."

Ask = Callable[[str, str, int], dict]

EXTRACT_TOKENS = 6000


def known_lines(nodes: list[Node]) -> str:
    return "\n".join(f"- {node.type}:{node.title}: {node.summary[:160]}" for node in nodes) or "- (nothing yet)"


def extract(
    ask: Ask, name: str, role: str, text: str, known: list[Node], documents: bool = False, owner: bool = False, project: str | None = None,
    types: set[str] | None = None, knowledge: str | None = None,
) -> dict:
    """The model's proposal: {"nodes": [...], "edges": [...], "document": {...} | None}. `owner`: the owner is speaking
    (verified), so the owner's own types (self_rule) are offered. `project`: the name of the project the work was on.
    `types`: offer these instead of the role's (a shared layer's: ontology.LAYER_TYPES). `knowledge`: whose knowledge item
    this is ("the company", or a project's name): every fact is extracted, and standing rules marked."""
    system = EXTRACT_SYSTEM.format(
        name=name, intro=ontology.profile(role).intro, types=ontology.prompt_types(role, owner, types), cap=SUMMARY_MAX,
        owner_rule=OWNER_RULE if owner else "",
        default_sensitivity=PRIVATE_BY_DEFAULT if owner and str(role or "").upper() == ontology.SECRETARY else "",
        document_rule=DOCUMENT_RULE if documents else "",
        project_rule=PROJECT_RULE.format(project=project) if project and not knowledge else "",
        knowledge_rule=KNOWLEDGE_RULE.format(where=knowledge) if knowledge else "",
        document_shape=',\n"document": null or {"title": "...", "markdown": "..."}' if documents else "",
        standing_shape=', "standing": false' if knowledge else "",
    )
    prompt = f"Already remembered (reuse these names):\n{known_lines(known)}\n\n---\n{text[:16000]}"
    #-- room for a full answer: a task's learning often runs past 3000 tokens, and a cut answer is asked again shorter
    found = ask(system, prompt, EXTRACT_TOKENS)
    return found if isinstance(found, dict) else {}


def _confidence(item: dict, default: float = 0.7) -> float:
    try:
        return max(0.0, min(1.0, float(item.get("confidence", default))))
    except (TypeError, ValueError):
        return default


def endpoint(memory: Memory, ref: object, source: str, project_id: str = "", held_by: str = "") -> str | None:
    """A relation's end as the model named it: an existing node (the project's, else a general one), or a stub for an
    entity (a person, a service...) that nothing else is known of yet, in the project. A claim is never made up from a
    relation. Another project's entry, or what another chat app holds, is never an end (`held_by`: the app this was
    learned through while its project wasn't known; its stubs are held by it too)."""
    if not isinstance(ref, str):
        return None
    node_id = memory.ref_to_id(ref, project_id, held_by)
    found = memory.get(node_id) if node_id else None
    if found:
        if found.held_by:
            return node_id if found.held_by == held_by else None
        return node_id if not found.project_id or found.project_id == project_id else None
    if not node_id:
        return None
    type, title = ref.split(":", 1)
    #-- a subject a shared layer holds: pointed at there, never made again here (one subject, one place)
    shared = None if held_by or memory.layer else memory.shared_match(type.strip().lower(), title.strip(), project=project_id or GENERAL)
    if shared:
        return shared.ref
    if type.strip().lower() not in ENTITY_TYPES:
        return None
    return memory.upsert(type, title, "", 0.5, source, project_id=project_id, held_by=held_by)


def same_fact(mine: str, shared: str) -> bool:
    """Whether two summaries say the same: equal, or one holds the other (case and spacing aside); nothing said is the same."""
    a, b = (re.sub(r"\W+", " ", text).strip().lower() for text in (mine, shared))
    return not a or a == b or a in b or b in a


def names_any(text: str, terms: list[str]) -> bool:
    """Whether a text names any of these (a project's name, people, URLs): a general lesson must name none."""
    lowered = text.lower()
    return any(term and len(term) > 2 and term.lower() in lowered for term in terms)


def remember(
    memory: Memory, found: dict, source: str, project_id: str = "", origin: str | None = None, writer: str = "agent", sensitivity: str | None = None,
    project_terms: list[str] | None = None, said_by: str = "", said_to: str = "", held_by: str = "",
    shared: Callable[[str, str, str], str | None] | None = None, contradictions: list[dict] | None = None,
) -> tuple[list[str], int]:
    """Writes the proposal: nodes first (so relations can name them), then the relations. Each node keeps its sources and
    `origin` (the task or chat message it was learned in). `writer`: the owner when the owner said it (verified), else the
    agent (memory.upsert refuses what that writer may not write). `sensitivity`: the default when the model gave none.
    `project_id`: the project the work was on: entries are its own, except a general lesson (scope agent) that names
    nothing of `project_terms` (its name, people, URLs); one that does is dropped. `said_by` / `said_to`: who it was learned
    from and who it was for (a person as "Name <email>", "the owner", an agent's name), kept on each entry for search.
    `held_by`: learned through a chat app while the project wasn't known (design/chat-socket-plan.md §4): everything is
    held by that app, except what the agent learned about itself.
    `shared(type, scope, sensitivity)`: the layer an entry goes to (a project's id, "" for the company's) or None (the
    agent's own); a layer that can't be written now leaves it the agent's own. `contradictions`: what disagreed with a
    shared entry is added here, for the caller to report to that layer's writer. Returns (node ids, relations); a shared
    entry's id is `<layer>/<id>`."""
    written: list[str] = []
    to_layers: dict[str, list[dict]] = {}
    for item in found.get("nodes") or []:
        if not isinstance(item, dict) or shared is None or held_by:
            continue
        kind, wanted = str(item.get("type", "")).strip().lower(), str(item.get("sensitivity") or "").strip().lower()
        target = shared(kind, str(item.get("scope") or ""), wanted if wanted in ontology.SENSITIVITIES else str(sensitivity or ""))
        if target is not None and kind in ontology.LAYER_TYPES and (wanted or sensitivity) != "private":
            to_layers.setdefault(target, []).append(item)
    for target, items in list(to_layers.items()):
        try:
            ids, _ = memory.layers.write(target, lambda store, items=items, target=target: _write_layer(store, items, found.get("edges") or [], source, origin, writer, said_by, said_to, target))
            written.extend(ids)
        except (LayerUnavailable, AttributeError) as error:
            memory.log(f"memory: kept as the agent's own ({error})")
            del to_layers[target]
    routed = {id(item) for items in to_layers.values() for item in items}
    for item in found.get("nodes") or []:
        if id(item) in routed:
            continue
        if not isinstance(item, dict):
            continue
        attrs = item.get("attrs") if isinstance(item.get("attrs"), dict) else {}
        attrs = {**({"said_by": said_by} if said_by else {}), **({"said_to": said_to} if said_to else {}), **attrs}
        general = item.get("scope") == "agent"
        if project_id and general and names_any(f"{item.get('title', '')} {item.get('summary', '')} {attrs}", project_terms or []):
            memory.log(f"memory: a general lesson that names the project is dropped: {str(item.get('title', ''))[:60]}")
            continue
        sources = item.get("sources") if isinstance(item.get("sources"), list) else []
        refs = [*sources, *([origin] if origin else [])]
        wanted = str(item.get("sensitivity") or "").strip().lower()
        kind = str(item.get("type", "")).strip().lower()
        private = (wanted if wanted in ontology.SENSITIVITIES else sensitivity) == "private"
        #-- one subject, one place: what a shared layer the work reaches holds isn't written again here
        match = None
        if kind in ontology.LAYER_TYPES and not private and not held_by:
            match = memory.shared_match(kind, str(item.get("title", "")), attrs, project=("" if general else project_id) or GENERAL)
        if match and (kind in ENTITY_TYPES or same_fact(str(item.get("summary", "")), match.summary)):
            continue
        node_id = memory.upsert(
            kind, str(item.get("title", "")), str(item.get("summary", "")), _confidence(item), source, refs, attrs=attrs,
            scope=("agent" if general else "project") if project_id else item.get("scope"),
            sensitivity=wanted if wanted in ontology.SENSITIVITIES else sensitivity, writer=writer, project_id="" if general else project_id,
            held_by="" if not held_by or kind in ontology.SELF_TYPES else held_by,
        )
        if node_id:
            written.append(node_id)
            if match:
                #-- it disagrees with the shared entry: kept as the agent's own, related, and reported to the layer's writer
                memory.relate(node_id, "contradicts", match.ref, _confidence(item), source)
                if contradictions is not None:
                    contradictions.append({"layer": match.layer, "type": kind, "title": match.title, "shared": match.summary, "mine": str(item.get("summary", ""))[:SUMMARY_MAX]})
    related = 0
    for edge in found.get("edges") or []:
        if not isinstance(edge, dict) or str(edge.get("rel", "")).strip().lower() not in RELATIONS:
            continue
        if _routed(edge, to_layers):
            continue
        src, dst = endpoint(memory, edge.get("from"), source, project_id, held_by), endpoint(memory, edge.get("to"), source, project_id, held_by)
        #-- from the agent's own entry only: a shared entry never points into the agent's own memory
        if src and dst and "/" not in src and memory.relate(src, str(edge["rel"]), dst, _confidence(edge), source):
            related += 1
    return written, related


def _names(item: dict) -> set[str]:
    return {f"{str(item.get('type', '')).strip().lower()}:{slug(str(item.get('title', '')))}"}


def _ref_name(ref: object) -> str:
    if not isinstance(ref, str) or ":" not in ref:
        return ""
    type, title = ref.split(":", 1)
    return f"{type.strip().lower()}:{slug(title)}"


def _routed(edge: dict, to_layers: dict[str, list[dict]]) -> bool:
    """A relation written in a layer with its entries (_write_layer)."""
    names = {name for items in to_layers.values() for item in items for name in _names(item)}
    return _ref_name(edge.get("from")) in names


def _write_layer(store: Memory, items: list[dict], edges: list, source: str, origin: str | None, writer: str, said_by: str, said_to: str, target: str) -> tuple[list[str], int]:
    """The entries routed to one shared layer, and the relations from them, written on its copy (memory_layers.write
    sends them as one batch). A layer's entries carry no project of their own: the layer is the project's."""
    ids: list[str] = []
    names: set[str] = set()
    related = 0
    scope = "project" if target else "company"
    for item in items:
        attrs = item.get("attrs") if isinstance(item.get("attrs"), dict) else {}
        attrs = {**({"said_by": said_by} if said_by else {}), **({"said_to": said_to} if said_to else {}), **attrs}
        sources = item.get("sources") if isinstance(item.get("sources"), list) else []
        node_id = store.upsert(
            str(item.get("type", "")), str(item.get("title", "")), str(item.get("summary", "")), _confidence(item), source,
            [*sources, *([origin] if origin else [])], attrs=attrs, scope=scope, writer=writer,
        )
        if node_id:
            ids.append(f"{store.layer}/{node_id}")
            names |= _names(item)
    for edge in edges:
        if isinstance(edge, dict) and _ref_name(edge.get("from")) in names and str(edge.get("rel", "")).strip().lower() in RELATIONS:
            src, dst = endpoint(store, edge.get("from"), source), endpoint(store, edge.get("to"), source)
            if src and dst and store.relate(src, str(edge["rel"]), dst, _confidence(edge), source):
                related += 1
    return ids, related


def remember_shared(memory: Memory, found: dict, target: str, source: str, origin: str | None = None, writer: str = "agent") -> tuple[list[str], int]:
    """An extraction made for a shared layer (a PM's review of a hand-in: the project's; the secretary's review of a PM's:
    the company's), written there as one batch: every entry it may hold, never what is always the agent's own or
    private. Raises LayerUnavailable when this agent can't write the layer now."""
    items = [
        item for item in found.get("nodes") or []
        if isinstance(item, dict) and str(item.get("type", "")).strip().lower() in ontology.LAYER_TYPES and str(item.get("sensitivity") or "").strip().lower() != "private"
    ]
    if not items:
        return [], 0
    return memory.layers.write(target, lambda store: _write_layer(store, items, found.get("edges") or [], source, origin, writer, "", "", target))


#-- who is who, as the agent above said it (the chain): the secretary speaks for the tenant owner, a PM for its project's
#-- engineers. Kept at once, as the chain's word (identity.vouch, how="chain"), never waiting for the conversation to close:
#-- the person may write on that channel the next minute. Never over the owner's own word.

#-- a chat channel the runtime binds accounts on, as the model may name it
CHAIN_CHANNELS = {"telegram": "telegram", "slack": "slack", "lark": "lark", "feishu": "lark", "gchat": "gchat", "google chat": "gchat",
                  "google_chat": "gchat", "googlechat": "gchat"}

#-- worth asking about: an email, a channel's name, or an account id (Telegram's digits, Slack's U…, Lark's ou_…)
ACCOUNT_HINT = re.compile(r"@[\w-]+\.|\b(telegram|slack|lark|feishu|google chat|gchat)\b|\b\d{6,}\b|\b[UW][A-Z0-9]{8,}\b|\bou_[0-9a-f]{8,}", re.IGNORECASE)

CHAIN_SYSTEM = """{speaker} is above you on your team{owner_part}. From their message below, list every chat account they say who it
belongs to. Only accounts they plainly identify, never guessed:
- channel: telegram, slack, lark or gchat
- account: the account's id exactly as written (Telegram's number, Slack's U…, Lark's ou_…), never a display name or @handle
- email: the person's email, when they give it
- owner: true when they say it is the tenant owner's own account (the boss, the company's owner, "anh"/"chị" meaning the owner)
- level: "trusted" when they say work may be done for the person (trusted, run things for them, do what they ask), "not_trusted"
  when they say the account is not to be trusted (someone else, an impostor), else "verified" (only who it is)
- projects: for trusted, the projects it is on, by name as they say them ("all" for every project); else []
Answer with JSON only: {{"accounts": [{{"channel": "...", "account": "...", "email": "", "owner": false, "level": "verified", "projects": []}}]}}"""

LEVEL_WORDS = {"trusted": "trusted", "verified": "verified", "known": "verified", "not_trusted": "revoked", "revoked": "revoked"}


def chain_accounts(ask: Ask, speaker: str, text: str, for_owner: bool) -> list[dict]:
    """The chat accounts the agent above identified in `text`: [{channel, account, email, owner, level, projects}], checked
    here. `for_owner`: the speaker speaks for the tenant owner (the secretary): only then may an account be the owner's, or
    someone be trusted (anyone else's word is who they are, no more: design/trust-levels-plan.md)."""
    if not ACCOUNT_HINT.search(text or ""):
        return []
    owner_part = ", and speaks for the tenant owner" if for_owner else ""
    found = ask(CHAIN_SYSTEM.format(speaker=speaker, owner_part=owner_part), text[:4000], 800)
    out = []
    for item in (found or {}).get("accounts") or [] if isinstance(found, dict) else []:
        if not isinstance(item, dict):
            continue
        channel = CHAIN_CHANNELS.get(str(item.get("channel") or "").strip().lower())
        account = str(item.get("account") or "").strip()
        #-- an id as it stands in the message: never one the model made up or a name it rewrote
        if not channel or not account or account not in text or " " in account:
            continue
        level = LEVEL_WORDS.get(str(item.get("level") or "").strip().lower(), "verified")
        if level == "trusted" and not for_owner:
            level = "verified"
        projects = [str(name).strip() for name in item.get("projects") or [] if str(name).strip()] if level == "trusted" else []
        out.append({"channel": channel, "account": account, "email": str(item.get("email") or "").strip(),
                    "owner": bool(item.get("owner")) and for_owner, "level": level, "projects": projects})
    return out


def keep_chain_word(memory: Memory, accounts: list[dict], source: str, owner_emails: list[str],
                    projects_named: Callable[[list[str]], tuple[list[str], list[str]]] | None = None) -> list[str]:
    """What the agent above said of these accounts, kept as the chain's word: an account named the owner's is bound to the
    owner's email (so it is the owner on that channel), one with an email to that person, else the account alone; trusted
    only on the projects named that are the agent's own (`projects_named`: names to ids, and the names that are none),
    verified when none is. The owner's own word always stands (identity.vouch). Returns what was kept, for the log."""
    from . import identity

    kept = []
    for item in accounts:
        if item["owner"] and not owner_emails:
            continue
        address = owner_emails[0] if item["owner"] else identity.normal_email(item["email"])
        level, projects = ("trusted", [identity.ALL_PROJECTS]) if item["owner"] else (item["level"], [])
        if level == "trusted" and not item["owner"]:
            projects = (projects_named(item["projects"])[0] if projects_named else []) if item["projects"] else []
            if not projects:
                level = "verified"
        pair = (item["channel"], item["account"])
        if identity.vouch(memory, address if "@" in address else "", level, source, [pair], how="chain", projects=projects):
            who = "the tenant owner" if item["owner"] else address or "them"
            on = f" on {','.join(projects)}" if level == "trusted" and not item["owner"] else ""
            kept.append(f"{item['channel']}:{item['account']} = {who} ({level}{on})")
    return kept
