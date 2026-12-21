"""What a task's run decides with tools (docs/planning-in-the-run-plan.md): questions asked like a colleague would, the
guards on them, and when a plan waits for the giver's go. Pure rules, no platform calls: tasks.py acts on them."""

from __future__ import annotations

import re
from typing import Any

#-- questions per task, to anyone: past it the run goes on with what it has and says what is missing in the hand-in
MAX_ASKS = 5
#-- questions in one message, and the options one may offer
MAX_QUESTIONS_AT_ONCE = 4
MAX_OPTIONS = 4
#-- a plan waits for the giver's go above this much work, in the agents' own working time (or with more than one engineer
#-- on it): an hour of an agent's work is a big change, days of a person's
APPROVAL_HOURS = 1.0
#-- a clear order (nothing for the giver to decide) starts without a plan up to this much agent work
CLEAR_ORDER_MAX_HOURS = 4.0
#-- an unanswered question to the tenant owner gets one reminder after this long, sent in the day; one to an agent goes
#-- to whoever runs that agent after an hour
REMIND_AFTER_S = 4 * 3600
ESCALATE_AFTER_S = 3600
DAY_HOURS = range(8, 20)

#-- what only the tenant owner can do (OWNER_ONLY): asked of an agent, it loops (a teammate can't do it either)
OWNER_ONLY_WORDS = re.compile(
    r"\b(re-?authori[sz]e|authori[sz]e|sign[- ]?in|log[- ]?in|credential|password|api[- ]?key|token|oauth|connector|grant (?:me )?access|"
    r"give (?:me |us )?access|billing|payment|invite (?:me|us))\b",
    re.IGNORECASE,
)


def normalized(text: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", text.lower()).split())


def clean_questions(raw: Any) -> tuple[list[dict], str | None]:
    """The questions as asked, checked: (questions, None), or ([], what to fix)."""
    items = raw if isinstance(raw, list) else []
    out = []
    for item in items:
        if not isinstance(item, dict):
            continue
        question = str(item.get("question") or "").strip()
        if not question:
            continue
        options = [str(option).strip()[:200] for option in (item.get("options") or []) if str(option).strip()][:MAX_OPTIONS]
        if len(options) == 1:
            return [], f"\"{question[:80]}\" has one option: give 2 to {MAX_OPTIONS}, or none for an open question."
        out.append({"question": question[:600], "options": options})
    if not out:
        return [], "Ask at least one precise question."
    if len(out) > MAX_QUESTIONS_AT_ONCE:
        return [], f"At most {MAX_QUESTIONS_AT_ONCE} questions at once: keep the ones whose answer changes what gets built."
    return out, None


def questions_text(questions: list[dict]) -> str:
    """The questions as one message: numbered, each with its options. No fixed words: the run writes them in the asker's
    language, its recommendation first and marked there."""
    lines = []
    for number, item in enumerate(questions, 1):
        lines.append(f"{number}. {item['question']}" if len(questions) > 1 else item["question"])
        for index, option in enumerate(item["options"]):
            lines.append(f"   {chr(ord('a') + index)}) {option}")
    return "\n".join(lines)


def ask_refusal(to_agent: bool, questions: list[dict], asked: list[dict], to: str) -> str | None:
    """Why this ask isn't sent (the run hears it and goes another way), or None. `asked`: the task's earlier asks, each
    {"to", "questions": [normalized question], "answer"?}."""
    if len(asked) >= MAX_ASKS:
        return (f"You have asked {len(asked)} times on this task: no more. Go on with what you have and the sensible defaults; say in your "
                "hand-in what is missing and why.")
    if to_agent:
        for item in questions:
            if OWNER_ONLY_WORDS.search(item["question"]):
                return ("That is the tenant owner's to do or decide (a sign-in, a credential, an authorization, access, billing): no teammate can "
                        "do it either. Ask the tenant owner with ask_owner, or hand in what is done and say what waits on it.")
    for item in questions:
        mine = normalized(item["question"])
        for earlier in asked:
            if earlier.get("to") == to and mine in earlier.get("questions", []):
                answer = str(earlier.get("answer") or "").strip()
                return (f"You asked {to} that already" + (f"; the answer was: {answer[:600]}" if answer else " and wait for the answer")
                        + ". Don't ask it again: go on with it.")
    return None


def spoken_hours(hours: float) -> str:
    """An estimate as said: minutes under an hour."""
    if hours < 1:
        return f"{round(hours * 60)} minutes"
    return "an hour" if hours == 1 else f"{hours:g} hours"


def needs_approval(giver_is_owner_or_secretary: bool, hours: float | None, parts_to: list[str], clear_order: bool = False) -> bool:
    """A plan waits for the giver's go when the tenant owner or the secretary gave the work and it is big: more than
    APPROVAL_HOURS, or parts for more than one person. Work that touches production is the run's own call (its brief).
    A clear order (their words already settle what to build and where it goes: nothing in a plan for them to weigh) for
    one person, up to CLEAR_ORDER_MAX_HOURS, starts at once: asking "go?" of what they just said only repeats it."""
    if not giver_is_owner_or_secretary:
        return False
    if len(set(parts_to)) > 1:
        return True
    if clear_order and (hours or 0) <= CLEAR_ORDER_MAX_HOURS:
        return False
    return (hours or 0) > APPROVAL_HOURS


#-- the two answers a plan's question offers (what the giver clicks, or starts their answer with)
PLAN_GO, PLAN_CHANGE = "Go ahead", "Change it (say how)"


def answer_words(answer: str) -> str:
    """An answer as the giver gave it: after "A:" (answers come as "Q: …\\nA: …"), without the option's letter."""
    said = answer.split("\nA:", 1)[1] if "\nA:" in answer else answer
    return re.sub(r"^\s*[a-d]\)\s*", "", said.strip(), flags=re.IGNORECASE).strip()


def plan_answer_by_option(answer: str, go: str = PLAN_GO, change: str = PLAN_CHANGE) -> bool | None:
    """The giver's answer to a plan, when it is one of its options: go (True) or a change (False). Anything else (their own
    words, "ok, làm đi" or "change it → message Lisa") is None: read for what it means (tasks.py, plan_answer)."""
    said = normalized(answer_words(answer).replace("(recommended)", ""))
    if said == normalized(go):
        return True
    if said == normalized(change) or said.startswith(normalized(change.split("(")[0])):
        return False
    return None


#-- a plan or a part that cites a rule ("per the standing decision"): only a rule the brief lists may be cited
STANDING_CLAIM = re.compile(
    r"\b(?:standing|established|agreed|usual|team)\s+(?:decision|rule|practice|process|convention|policy)\b|\bper (?:the |our )?(?:decision|rule|convention|policy)\b",
    re.IGNORECASE,
)
ADDED_ONLY_AS_ASKED = ("Only what was asked: anything you add beyond it says where it comes from: the giver's words, a standing rule your brief "
                       "lists (by its words), or \"my addition\".")


def unbacked_rule(text: str, rules: str) -> str | None:
    """A rule cited that the brief doesn't list (what someone did once is not a rule): what to fix, or None."""
    if not STANDING_CLAIM.search(text or "") or rules.strip():
        return None
    return ("Your brief lists no standing rules for this work, so nothing here is one: what you add beyond what was asked is your own "
            "addition. Say \"my addition\" for it, or leave it out.")
