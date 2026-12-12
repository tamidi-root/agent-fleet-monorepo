"""The memory ontology (design plan §7.1, §7.2, §7.2a): one set of typed nodes and relations for every agent, with a
profile per role (secretary, PM, engineer). A profile decides what a role is offered to write (the extraction prompt,
memory_write) and what it puts first (always in the working set, never faded); never what can be stored or found:
storage, search, snapshots and restore take every type."""

from __future__ import annotations

from dataclasses import dataclass

SECRETARY, PROJECT_MANAGER, ENGINEER = "SECRETARY", "PROJECT_MANAGER", "ENGINEER"

#-- every type: its group in the extraction prompt, and what it holds (with its usual attributes)
TYPES: dict[str, tuple[str, str]] = {
    "person": ("actors", "a human (role, email, timezone, working_hours, contact_preference)"),
    "agent": ("actors", "an AI teammate (role, good_at)"),
    "team": ("actors", "a group of people or agents"),
    "organization": ("actors", "a client, vendor or partner company (kind: client|vendor|partner, domain, url)"),
    "channel_identity": ("actors", "one account on one chat channel bound to one email (channel, account_id: the stable id, never a display name; "
                         "email, trust: trusted|unverified|suspect|revoked, verified_how)"),
    "project": ("work", "a project (status, url)"),
    "milestone": ("work", "a dated goal of a project (due, status)"),
    "epic": ("work", "a large piece of work (status, url)"),
    "task_outcome": ("work", "a pointer to a piece of work: the feature and project it was for, and its task id (the details are on the task board)"),
    "issue": ("work", "a bug or problem (status, url)"),
    "release": ("work", "a release (version, date, url)"),
    "incident": ("work", "an outage or failure (date, impact, url)"),
    "review": ("work", "a review's verdict and what it found"),
    "estimate": ("work", "an estimate kept with what it turned out to be (for, estimated, actual, unit)"),
    "meeting": ("work", "a meeting or event, past or planned (when, where, attendees, outcome)"),
    "routine": ("work", "a recurring duty (what, cadence e.g. 'Mondays 9:00', for whom)"),
    "follow_up": ("work", "something to chase with someone (with, about, by, status: open|closed)"),
    "commitment": ("work", "a promise made by or to you (what, owed_to or owed_by, due, status: open|kept|dropped)"),
    "account": ("systems", "a service or subscription the company has (service, url, owner, plan, renews); never credentials"),
    "repository": ("systems", "a code repository (url, default_branch)"),
    "service": ("systems", "a running service: what it does (owner, repository, deploy_target); deployed_to its environments, exposes its endpoints"),
    "component": ("systems", "a part of a service or repository"),
    "environment": ("systems", "staging, production, a preview... of a project (purpose, deployed_from: the branch or pipeline, data: real or test, "
                    "access: how to reach it, never credentials); its services are deployed_to it, how to test it is a procedure about it"),
    "endpoint": ("systems", "one way into a service in one environment (url, kind: web|api|admin|websocket|other, login: how to sign in "
                 "and which test account kind, where its secret is kept, never the secret)"),
    "integration": ("systems", "a connection to another system"),
    "api": ("systems", "an API (url, auth: how, never credentials)"),
    "decision": ("claims", "what was decided (rationale, decided_by, valid_from)"),
    "requirement": ("claims", "something the work must do"),
    "constraint": ("claims", "a limit the work must respect"),
    "convention": ("claims", "how things are done here"),
    "preference": ("claims", "what someone likes or wants"),
    "assumption": ("claims", "something taken as true without proof"),
    "risk": ("claims", "what could go wrong (likelihood, impact, status: open|closed)"),
    "open_question": ("claims", "something not known yet, and who can answer it"),
    "procedure": ("know-how", "short steps for doing something"),
    "lesson": ("know-how", "what to do differently, and when it applies"),
    "term": ("know-how", "a definition"),
    "document": ("pointers", "a document someone can read (url)"),
    "self": ("self", "you yourself (name, role, email, owner_emails, languages)"),
    "self_rule": ("self", "a rule the owner set about who you are and what you may do"),
    "self_observation": ("self", "what you noticed about yourself: a strength, weakness or tendency, and what to do about it, with its evidence"),
    "disclosure": ("self", "confidential information you shared: what, to whom, when, and the owner's approval"),
}
NODE_TYPES = set(TYPES)

RELATIONS = {
    "member_of", "owns", "works_on", "assigned_to", "reports_to", "works_for", "responsible_for", "attends",
    "part_of", "depends_on", "implements", "deployed_to", "exposes", "documented_in", "client_of",
    "decided_in", "supersedes", "contradicts", "affects", "blocks", "caused_by", "resolved_by", "owed_to",
    "prefers", "about", "mentions", "identifies",
}
#-- entities a relation may name before anything else is known of them (a stub is made); claims are never stubs
ENTITY_TYPES = {
    "person", "agent", "team", "organization", "project", "milestone", "epic", "release", "meeting", "account",
    "repository", "service", "component", "environment", "endpoint", "integration", "api", "term", "document", "channel_identity",
}

SHARED = {
    "person", "agent", "team", "organization", "project", "document", "decision", "preference", "convention", "constraint",
    "requirement", "open_question", "procedure", "lesson", "term", "commitment", "channel_identity", "self", "self_rule",
    "self_observation", "disclosure",
}

#-- self-knowledge and identity (design/agent-identity-trust-plan.md §4): what the agent must never lose, and who may
#-- write it. `self` and `self_rule` are the owner's (and the runtime's): an agent's own reflection or a message from
#-- anyone else never writes them. A channel identity's trust is set by the runtime (the channel's verified email, a
#-- challenge) or the owner, never by the model; a disclosure only by the disclosure_log tool.
SELF_TYPES = {"self", "self_rule", "self_observation"}
OWNER_ONLY = {"self", "self_rule"}
TOOL_ONLY = {"disclosure"}
#-- never in a shared layer (docs/shared-memory-plan.md): the agent's own self-knowledge, the address book's bindings and
#-- the disclosure log. What is private, or from an unverified source, stays in the agent's own memory too.
ALWAYS_PERSONAL = SELF_TYPES | {"channel_identity", "disclosure"}
#-- what a shared layer (the company's, a project's) takes: one extraction serves every role, so every other type
LAYER_TYPES = NODE_TYPES - ALWAYS_PERSONAL
#-- every role keeps these first and never fades them
ALWAYS_PINNED = {"self", "self_rule"}
ALWAYS_PROTECTED = {"self", "self_rule", "channel_identity", "disclosure"}
ALWAYS_NEAR = {"self_observation"}
TRUST_LEVELS = ("trusted", "verified", "unverified", "suspect", "revoked")
#-- how a channel identity was verified; only the first three make it trusted (on a trusted channel)
VERIFIED_HOW = ("channel", "challenge", "owner", "self_claimed")
#-- who may see a node (§4.3): private = the owner only (and never synced as knowledge or shared with another agent)
SENSITIVITIES = ("private", "team", "company")

#-- types that fade sooner once they are over (a past meeting, a kept promise, a closed follow-up), and the attribute
#-- values that mean "still going" (a protected type is protected only while it is)
CLOSED_STATUSES = {"kept", "dropped", "done", "closed", "cancelled", "resolved"}
FADE_SOON = {"meeting", "commitment", "follow_up"}
WHILE_OPEN = {"commitment", "risk", "follow_up"}


@dataclass(frozen=True)
class Profile:
    role: str
    intro: str
    own: frozenset[str]
    #-- always offered when they touch the work (§6 working set)
    pinned: frozenset[str]
    #-- never faded by compaction (§7.3 step 5); WHILE_OPEN types only while open
    protected: frozenset[str]
    #-- linked to a hit, these come along into the working set
    near: frozenset[str]

    def __post_init__(self) -> None:
        #-- self-knowledge and identity come first for every role (§4.4)
        object.__setattr__(self, "pinned", frozenset(self.pinned | ALWAYS_PINNED))
        object.__setattr__(self, "protected", frozenset(self.protected | ALWAYS_PROTECTED))
        object.__setattr__(self, "near", frozenset(self.near | ALWAYS_NEAR))

    @property
    def types(self) -> set[str]:
        return SHARED | self.own

    def writable(self, owner: bool = False) -> set[str]:
        """What this role may write: its types, less the owner's own (unless the owner said it) and the tool-only ones."""
        return {name for name in self.types if name not in TOOL_ONLY and (owner or name not in OWNER_ONLY)}


PROFILES = {
    SECRETARY: Profile(
        SECRETARY,
        "an AI secretary: the company owner's right hand for people, clients, meetings, commitments, accounts and routines",
        frozenset({"meeting", "account", "routine", "follow_up"}),
        #-- the secretary keeps the address book (§4.4)
        frozenset({"commitment", "follow_up", "preference", "person", "organization", "routine", "channel_identity"}),
        frozenset({"person", "organization", "preference", "commitment"}),
        frozenset({"person", "agent", "team", "organization", "project", "meeting", "account"}),
    ),
    PROJECT_MANAGER: Profile(
        PROJECT_MANAGER,
        "an AI project manager: a project's scope, milestones, risks and decisions, and the team doing the work",
        #-- the PM also keeps where the project runs (environments, services, endpoints): it acceptance-tests them
        frozenset({"milestone", "epic", "release", "risk", "assumption", "estimate", "task_outcome", "repository", "environment", "service", "endpoint"}),
        frozenset({"decision", "risk", "milestone", "commitment", "preference", "person"}),
        frozenset({"person", "decision", "risk"}),
        frozenset({"person", "agent", "team", "organization", "project", "milestone", "epic"}),
    ),
    ENGINEER: Profile(
        ENGINEER,
        "an AI software engineer: the product's code, systems and how they are built, deployed and run",
        frozenset({"repository", "service", "component", "environment", "endpoint", "integration", "api", "issue", "incident", "review", "task_outcome"}),
        frozenset({"convention", "procedure", "decision", "preference"}),
        frozenset({"convention", "procedure", "decision"}),
        frozenset({"person", "agent", "team", "project", "service", "repository"}),
    ),
}
#-- before the role is known (and for a role without a profile): every type, the first version's rules
DEFAULT = Profile(
    "",
    "an AI teammate",
    frozenset(NODE_TYPES - SHARED),
    frozenset({"preference", "person", "convention", "decision"}),
    frozenset({"person", "decision", "preference", "convention"}),
    frozenset({"person", "agent", "team", "project", "service", "repository", "preference", "convention", "decision"}),
)


def profile(role: str | None) -> Profile:
    return PROFILES.get(str(role or "").upper(), DEFAULT)


def is_open(attrs: dict) -> bool:
    return str((attrs or {}).get("status") or "").strip().lower() not in CLOSED_STATUSES


def prompt_types(role: str | None, owner: bool = False, types: set[str] | None = None) -> str:
    """The role's types as the extraction prompt lists them, by group: the owner's own (self, self_rule) only when it is
    the owner speaking. `types`: these instead (a shared layer's)."""
    groups: dict[str, list[str]] = {}
    wanted = types if types is not None else profile(role).writable(owner)
    for name, (group, text) in TYPES.items():
        if name in wanted:
            groups.setdefault(group, []).append(f"{name} ({text})")
    return "\n".join(f"- {group}: " + "; ".join(items) for group, items in groups.items())
