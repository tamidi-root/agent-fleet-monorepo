"""What an agent learns (design/agent-runtime-plan.md §7, §8.2): after a conversation or a finished piece of work, the
cheap model proposes memory against the ontology (typed nodes with attributes, and the relations between them), plus a
document when something is worth reading rather than acting on. The writes are ops like any other (memory.py)."""

from __future__ import annotations

from collections.abc import Callable

from . import ontology
from .memory import ENTITY_TYPES, RELATIONS, SUMMARY_MAX, Memory, Node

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
- Never write passwords, tokens, keys or other secrets.
- About yourself: a self_observation is only what this shows about you (a mistake, a correction, praise, a pattern) and what to
  do about it, linked caused_by → what showed it. It never changes or loosens a rule the owner set for you.
{owner_rule}- Sensitivity: "private" for what is only the owner's to know (their personal matters, money, opinions of people, unannounced
  plans, contracts, prices, anything they told you in confidence), else "team" or "company". {default_sensitivity}
- Summaries: one or two plain sentences, at most {cap} characters. Confidence: how sure the source makes it (0.0-1.0).
- Sources: memory is short, so keep where the details can be read again. For each entry, list what it came from: a call
  marked [source: ...] below (copy the text inside exactly), a URL, or a knowledge/<doc>.md key. Never invent a source.
{project_rule}{document_rule}
Answer with JSON only:
{{"nodes": [{{"type": "...", "title": "...", "summary": "...", "attrs": {{}}, "sources": [], "confidence": 0.8, "scope": "agent|project|company", "sensitivity": "private|team|company"}}],
"edges": [{{"from": "type:Title", "rel": "...", "to": "type:Title", "confidence": 0.8}}]{document_shape}}}"""

DOCUMENT_RULE = (
    "- If the owner asked to write something down as a document (notes, a plan, minutes, a summary to keep), also return it as a document "
    "in markdown: something people read is a document; a fact someone acts on is an entry.\n"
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


def known_lines(nodes: list[Node]) -> str:
    return "\n".join(f"- {node.type}:{node.title}: {node.summary[:160]}" for node in nodes) or "- (nothing yet)"


def extract(ask: Ask, name: str, role: str, text: str, known: list[Node], documents: bool = False, owner: bool = False, project: str | None = None) -> dict:
    """The model's proposal: {"nodes": [...], "edges": [...], "document": {...} | None}. `owner`: the owner is speaking
    (verified), so the owner's own types (self_rule) are offered. `project`: the name of the project the work was on."""
    system = EXTRACT_SYSTEM.format(
        name=name, intro=ontology.profile(role).intro, types=ontology.prompt_types(role, owner), cap=SUMMARY_MAX,
        owner_rule=OWNER_RULE if owner else "",
        default_sensitivity=PRIVATE_BY_DEFAULT if owner and str(role or "").upper() == ontology.SECRETARY else "",
        document_rule=DOCUMENT_RULE if documents else "",
        project_rule=PROJECT_RULE.format(project=project) if project else "",
        document_shape=',\n"document": null or {"title": "...", "markdown": "..."}' if documents else "",
    )
    prompt = f"Already remembered (reuse these names):\n{known_lines(known)}\n\n---\n{text[:16000]}"
    found = ask(system, prompt, 3000)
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
    if type.strip().lower() not in ENTITY_TYPES:
        return None
    return memory.upsert(type, title, "", 0.5, source, project_id=project_id, held_by=held_by)


def names_any(text: str, terms: list[str]) -> bool:
    """Whether a text names any of these (a project's name, people, URLs): a general lesson must name none."""
    lowered = text.lower()
    return any(term and len(term) > 2 and term.lower() in lowered for term in terms)


def remember(
    memory: Memory, found: dict, source: str, project_id: str = "", origin: str | None = None, writer: str = "agent", sensitivity: str | None = None,
    project_terms: list[str] | None = None, said_by: str = "", said_to: str = "", held_by: str = "",
) -> tuple[list[str], int]:
    """Writes the proposal: nodes first (so relations can name them), then the relations. Each node keeps its sources and
    `origin` (the task or chat message it was learned in). `writer`: the owner when the owner said it (verified), else the
    agent (memory.upsert refuses what that writer may not write). `sensitivity`: the default when the model gave none.
    `project_id`: the project the work was on: entries are its own, except a general lesson (scope agent) that names
    nothing of `project_terms` (its name, people, URLs); one that does is dropped. `said_by` / `said_to`: who it was learned
    from and who it was for (a person as "Name <email>", "the owner", an agent's name), kept on each entry for search.
    `held_by`: learned through a chat app while the project wasn't known (design/chat-socket-plan.md §4): everything is
    held by that app, except what the agent learned about itself. Returns (node ids, relations)."""
    written: list[str] = []
    for item in found.get("nodes") or []:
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
        node_id = memory.upsert(
            kind, str(item.get("title", "")), str(item.get("summary", "")), _confidence(item), source, refs, attrs=attrs,
            scope=("agent" if general else "project") if project_id else item.get("scope"),
            sensitivity=wanted if wanted in ontology.SENSITIVITIES else sensitivity, writer=writer, project_id="" if general else project_id,
            held_by="" if not held_by or kind in ontology.SELF_TYPES else held_by,
        )
        if node_id:
            written.append(node_id)
    related = 0
    for edge in found.get("edges") or []:
        if not isinstance(edge, dict) or str(edge.get("rel", "")).strip().lower() not in RELATIONS:
            continue
        src, dst = endpoint(memory, edge.get("from"), source, project_id, held_by), endpoint(memory, edge.get("to"), source, project_id, held_by)
        if src and dst and memory.relate(src, str(edge["rel"]), dst, _confidence(edge), source):
            related += 1
    return written, related
