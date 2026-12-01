"""What an agent learns (design/agent-runtime-plan.md §7, §8.2): after a conversation or a finished piece of work, the
cheap model proposes memory against the ontology (typed nodes with attributes, and the relations between them), plus a
document when something is worth reading rather than acting on. The writes are ops like any other (memory.py)."""

from __future__ import annotations

from collections.abc import Callable

from .memory import ENTITY_TYPES, RELATIONS, SUMMARY_MAX, Memory, Node

EXTRACT_SYSTEM = """You keep the long-term memory of {name}, an AI {role} at a software company.
From what follows, propose memory for future work: typed entries and how they relate.

Entry types (pick the closest; attributes are optional, never secrets):
- actors: person (a human: role, email, timezone, working_hours, contact_preference), agent (an AI teammate), team
- work: project, milestone, epic, task_outcome, issue, release, incident (status, date, url)
- systems: repository, service, component, environment, integration, api (url, owner, deploy_target, access: how, never credentials)
- claims: decision, requirement, constraint, convention, preference, assumption, risk, open_question (rationale, decided_by, valid_from)
- know-how: procedure (short steps), lesson (what to do differently, and when it applies), term (a definition)
- document: a pointer to a document someone can read (url)

Relations, "from" → "to": member_of, owns, works_on, assigned_to, reports_to · part_of, depends_on, implements, deployed_to,
documented_in · decided_in, supersedes, contradicts, affects, blocks, caused_by, resolved_by · prefers, about, mentions.

Rules:
- Only durable facts that would change a future decision. Skip small talk, one-off details, and what is already remembered unchanged.
- When you mean something already remembered, use its exact "type:Title" from the list given, and update it rather than adding a near-copy.
- Link every claim to what it is about (about, decided_in, prefers, affects...), and people and systems to their projects.
- A newer decision or convention that replaces an older one: supersedes. Two claims that can't both hold: contradicts.
- Never write passwords, tokens, keys or other secrets.
- Summaries: one or two plain sentences, at most {cap} characters. Confidence: how sure the source makes it (0.0-1.0).
- Sources: memory is short, so keep where the details can be read again. For each entry, list what it came from: a call
  marked [source: ...] below (copy the text inside exactly), a URL, or a knowledge/<doc>.md key. Never invent a source.
{document_rule}
Answer with JSON only:
{{"nodes": [{{"type": "...", "title": "...", "summary": "...", "attrs": {{}}, "sources": [], "confidence": 0.8, "scope": "agent|project|company"}}],
"edges": [{{"from": "type:Title", "rel": "...", "to": "type:Title", "confidence": 0.8}}]{document_shape}}}"""

DOCUMENT_RULE = (
    "- If the owner asked to write something down as a document (notes, a plan, minutes, a summary to keep), also return it as a document "
    "in markdown: something people read is a document; a fact someone acts on is an entry.\n"
)

Ask = Callable[[str, str, int], dict]


def known_lines(nodes: list[Node]) -> str:
    return "\n".join(f"- {node.type}:{node.title}: {node.summary[:160]}" for node in nodes) or "- (nothing yet)"


def extract(ask: Ask, name: str, role: str, text: str, known: list[Node], documents: bool = False) -> dict:
    """The model's proposal: {"nodes": [...], "edges": [...], "document": {...} | None}."""
    system = EXTRACT_SYSTEM.format(
        name=name, role=role.lower().replace("_", " "), cap=SUMMARY_MAX,
        document_rule=DOCUMENT_RULE if documents else "",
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


def endpoint(memory: Memory, ref: object, source: str) -> str | None:
    """A relation's end as the model named it: an existing node, or a stub for an entity (a person, a service...)
    that nothing else is known of yet. A claim is never made up from a relation."""
    if not isinstance(ref, str):
        return None
    node_id = memory.ref_to_id(ref)
    if not node_id or memory.get(node_id):
        return node_id
    type, title = ref.split(":", 1)
    if type.strip().lower() not in ENTITY_TYPES:
        return None
    return memory.upsert(type, title, "", 0.5, source)


def remember(memory: Memory, found: dict, source: str, project: str | None = None, origin: str | None = None) -> tuple[list[str], int]:
    """Writes the proposal: nodes first (so relations can name them), then the relations. Each node keeps its sources and
    `origin` (the task or chat message it was learned in). Returns (node ids, relations)."""
    written: list[str] = []
    for item in found.get("nodes") or []:
        if not isinstance(item, dict):
            continue
        attrs = item.get("attrs") if isinstance(item.get("attrs"), dict) else {}
        if project and item.get("scope") == "project":
            attrs = {"project": project, **attrs}
        sources = item.get("sources") if isinstance(item.get("sources"), list) else []
        refs = [*sources, *([origin] if origin else [])]
        node_id = memory.upsert(str(item.get("type", "")), str(item.get("title", "")), str(item.get("summary", "")), _confidence(item), source, refs, attrs=attrs, scope=item.get("scope"))
        if node_id:
            written.append(node_id)
    related = 0
    for edge in found.get("edges") or []:
        if not isinstance(edge, dict) or str(edge.get("rel", "")).strip().lower() not in RELATIONS:
            continue
        src, dst = endpoint(memory, edge.get("from"), source), endpoint(memory, edge.get("to"), source)
        if src and dst and memory.relate(src, str(edge["rel"]), dst, _confidence(edge), source):
            related += 1
    return written, related
