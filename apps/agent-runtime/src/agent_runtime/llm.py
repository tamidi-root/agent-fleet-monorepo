"""Model calls with the company's own key or its LiteLLM proxy (no platform gateway). How a provider is reached is its
adapter's business (model_adapters.py): this module chooses the model, enforces the allow-list, retries and meters.

Which model for which step follows the `model-selection` system skill (agent-runtime-plan.md §13.5): a small model for
extraction and triage, the balanced model for replies and work, the largest only for hard reasoning, always from the
models the owner allowed. The runtime enforces the allow-list and meters spend.
"""

from __future__ import annotations

import json
import re
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass, field

from .model_adapters import ModelError, adapter_for, current_part, out_of_credit, rate_limited, system_text  # noqa: F401 - system_text, ModelError: part of this module's API

#-- what a model writes when it means to say nothing (the turn's no_reply, "(no reply)", "NO_REPLY.")
NO_REPLY = re.compile(r"^\W*no[\s_-]*(reply|response|message)\W*$", re.IGNORECASE)

#-- rough list prices (USD per million tokens: input, output) to meter spend; unknown models count as the middle tier
PRICES = {
    "haiku": (1.0, 5.0),
    "sonnet": (3.0, 15.0),
    "opus": (15.0, 75.0),
    "fable": (15.0, 75.0),
    "gpt-4o-mini": (0.15, 0.6),
    "gpt-4o": (2.5, 10.0),
    "gpt-5": (1.25, 10.0),
}

TIERS = {
    "small": ["haiku", "mini", "flash"],
    "balanced": ["sonnet", "gpt-4o", "gpt-5", "pro"],
    "large": ["opus", "fable", "gpt-5"],
}


#-- the provider to use when one is out of credit or rate limited (the flag; set by the runtime): it sets `provider`
#-- aside for a while and returns the next one in the company's order of use, or None when none is left
next_provider: Callable[[Provider, bool], Provider | None] | None = None

#-- runtime modules and the part of the agent's work their calls are for (the closest caller decides; default chat)
PARTS = {"tasks": "task", "inner": "task", "memory": "memory", "learning": "memory", "knowledge": "memory", "ontology": "memory"}


class OutOfCredit(ModelError):
    """Every provider that could take the call is out of credit."""


#-- Own-key spend by part, USD: the platform can't see calls made with the company's own keys (or its own LiteLLM),
#-- so the agent reports them with its status; Platform tokens spend is read from the platform's LiteLLM instead.
_own_spend: dict[str, float] = {}
_own_lock = threading.Lock()


def note_spend(provider_type: str, part: str, usd: float) -> None:
    if provider_type == "PLATFORM" or usd <= 0:
        return
    with _own_lock:
        _own_spend[part] = _own_spend.get(part, 0.0) + usd


def take_own_spend() -> dict[str, float]:
    """What was spent on own keys since the last report, by part; put it back with return_own_spend if it isn't sent."""
    with _own_lock:
        taken = dict(_own_spend)
        _own_spend.clear()
    return taken


def return_own_spend(taken: dict[str, float]) -> None:
    with _own_lock:
        for part, usd in taken.items():
            _own_spend[part] = _own_spend.get(part, 0.0) + usd


#-- every call's tokens go here (the runtime logs them): {"step", "model", "input", "cache_read", "cache_write", "output", "cost_usd"}
on_usage: Callable[[dict], None] | None = None
#-- a system prompt given as parts: the first part is the stable prefix (cached), the rest changes from call to call
System = str | list[str]


def _step() -> str:
    """Which runtime step made the call: the first caller outside this module."""
    frame = sys._getframe(1)
    while frame and frame.f_globals.get("__name__") == __name__:
        frame = frame.f_back
    return frame.f_code.co_name if frame else "?"


def _part() -> str:
    """Which part of the agent's work the call is for, from the runtime module that made it."""
    frame = sys._getframe(1)
    while frame:
        module = str(frame.f_globals.get("__name__", "")).rsplit(".", 1)[-1]
        #-- the cheap JSON calls of memory extraction and lessons
        if module == "main" and frame.f_code.co_name == "ask":
            return "memory"
        if module in PARTS:
            return PARTS[module]
        frame = frame.f_back
    return "chat"


def _record(step: str, model: str, provider_type: str, fresh: int, cache_read: int, cache_write: int, output: int) -> float:
    prompt = fresh + cache_read + cache_write
    cost = token_cost(provider_type, model, prompt, cache_read, cache_write, output)
    if on_usage:
        try:
            on_usage({"step": step, "model": model, "input": prompt, "cache_read": cache_read, "cache_write": cache_write, "output": output, "cost_usd": cost})
        except Exception:  # noqa: BLE001 - metering never breaks a call
            pass
    return cost


@dataclass
class Provider:
    type: str
    models: list[str]
    key: str | None = None
    base_url: str | None = None
    #-- the company's order of use, 0 first
    priority: int = 0
    #-- platform tokens: the embedding models its catalog serves
    embedding_models: list[str] = field(default_factory=list)


@dataclass
class Attachment:
    name: str
    media_type: str
    data: bytes


@dataclass
class Reply:
    text: str
    model: str
    cost_usd: float = 0.0
    usage: dict = field(default_factory=dict)
    #-- why the model stopped (end_turn, max_tokens, refusal…): what explains an empty answer
    stop: str = ""


def choose_model(provider: Provider, step: str) -> str:
    """step: extract | triage → small; reply | work → balanced; reason → large."""
    tier = {"extract": "small", "triage": "small", "reply": "balanced", "work": "balanced", "reason": "large"}.get(step, "balanced")
    for wanted in (tier, "balanced", "small", "large"):
        for model in provider.models:
            if any(hint in model for hint in TIERS[wanted]):
                return model
    if not provider.models:
        raise ModelError(f"No models allowed for {provider.type}")
    return provider.models[0]


def tier_of(model: str) -> str:
    for tier in ("small", "large", "balanced"):
        if any(hint in model for hint in TIERS[tier]):
            return tier
    return "balanced"


def same_tier(provider: Provider, model: str) -> str:
    """The model of `provider` that stands in for `model` (another provider's): the same one if allowed, else the same tier."""
    if model in provider.models:
        return model
    tier = tier_of(model)
    return choose_model(provider, {"small": "extract", "large": "reason"}.get(tier, "work"))


def token_cost(provider_type: str, model: str, prompt: int, cache_read: int, cache_write: int, completion: int) -> float:
    """USD for one run's tokens, with the provider's cache discount (an unknown provider gets no discount)."""
    price_in, price_out = _price(model)
    try:
        write, read = adapter_for(provider_type).cache_prices(model)
    except ModelError:
        write, read = 1.0, 1.0
    fresh = max(prompt - cache_read - cache_write, 0)
    return (fresh * price_in + cache_write * price_in * write + cache_read * price_in * read + completion * price_out) / 1_000_000


def _price(model: str) -> tuple[float, float]:
    for hint, price in PRICES.items():
        if hint in model:
            return price
    return PRICES["sonnet"]


#-- the most room an answer is given when it ran out of it
MAX_TOKENS_CEILING = 16_000


def complete(provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment] | None = None, max_tokens: int = 1500) -> Reply:
    """history: [{"role": "user"|"assistant", "text": str}] oldest first; the new user turn is text + attachments. An answer
    that ran out of room (it would end mid-sentence) is asked for again with more, so none goes out cut off."""
    step = _step()
    cost = 0.0
    while True:
        reply = _complete_once(provider, model, system, history, text, attachments, max_tokens, step)
        cost += reply.cost_usd
        if reply.stop not in ("max_tokens", "length") or max_tokens >= MAX_TOKENS_CEILING:
            reply.cost_usd = cost
            return reply
        max_tokens = min(max_tokens * 4, MAX_TOKENS_CEILING)


def _complete_once(provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment] | None, max_tokens: int,
                   step: str = "?") -> Reply:
    if model not in provider.models:
        raise ModelError(f"{model} isn't allowed for {provider.type}")
    part = _part()
    token = current_part.set(part)
    try:
        while True:
            try:
                answer = adapter_for(provider.type).call(provider, model, system, history, text, attachments or [], max_tokens)
                break
            except ModelError as error:
                #-- the company's credit with this provider is used up, or its key hit its rate limit: the next one in
                #-- its order of use takes the call
                spent, limited = out_of_credit(error), rate_limited(error)
                if not (spent or limited) or not next_provider:
                    raise
                following = next_provider(provider, limited)
                if not following:
                    if limited:
                        raise ModelError(f"every AI provider is rate limited or out of credit (last: {provider.type}: {error})") from error
                    raise OutOfCredit(f"every AI provider is out of credit (last: {provider.type}: {error})") from error
                model, provider = same_tier(following, model), following
    finally:
        current_part.reset(token)
    cost = _record(step, model, provider.type, answer.fresh, answer.cache_read, answer.cache_write, answer.output)
    note_spend(provider.type, part, cost)
    return Reply(text=answer.text.strip(), model=model, cost_usd=cost, usage=answer.usage, stop=answer.stop)


def parse_json(text: str) -> dict:
    """The first JSON object in a model's answer (models sometimes wrap it in prose or a code fence)."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ModelError("The model gave no JSON")
    try:
        value = json.loads(text[start : end + 1])
    except json.JSONDecodeError as error:
        raise ModelError(f"The model's JSON doesn't parse: {error}") from None
    if not isinstance(value, dict):
        raise ModelError("The model's JSON isn't an object")
    return value


#-- the least room a structured answer gets
MIN_JSON_TOKENS = 1024


def complete_json(provider: Provider, model: str, system: System, text: str, max_tokens: int = 2000) -> tuple[dict, float]:
    """One structured answer, checked by the caller; one retry when the JSON doesn't parse."""
    cost = 0.0
    prompt = text
    last = ""
    #-- room for a model that reasons before it answers: a short limit can be spent before the answer starts (an empty reply)
    max_tokens = max(max_tokens, MIN_JSON_TOKENS)
    for _ in range(2):
        asked = system + "\n\nAnswer with one JSON object only." if isinstance(system, str) else [*system, "Answer with one JSON object only."]
        reply = complete(provider, model, asked, [], prompt, max_tokens=max_tokens)
        cost += reply.cost_usd
        last = reply.text or f"(empty, stopped: {reply.stop or 'unknown'})"
        try:
            return parse_json(reply.text), cost
        except ModelError as error:
            cut = reply.stop in ("max_tokens", "length") or reply.usage.get("output_tokens", reply.usage.get("completion_tokens", 0)) >= max_tokens
            if cut and not reply.text:
                #-- nothing written before the limit: more room, the same question
                max_tokens *= 4
                continue
            prompt = f"{text}\n\nYour previous answer was not valid JSON ({'it was cut off: be much shorter' if cut else error}). Answer with one JSON object only."
    raise ModelError(f"No valid JSON after a retry ({model}): {last[:300]!r}")


def attached_note(names: list[str]) -> str:
    """What goes with a message, said to the model that writes it: it never says something is attached that isn't."""
    if names:
        return f"\n\nAttached to your message (the person sees them): {', '.join(names)}. Mention only these as attached."
    return "\n\nNothing is attached to your message: never say a screenshot or file is attached; name where it can be found instead."


def sent_with(names: list[str]) -> str:
    """What a sent message carried, kept with its text in the conversation's memory: asked later, the agent knows."""
    return f"\n(sent with {len(names)} image{'s' if len(names) != 1 else ''}: {', '.join(names)})" if names else ""
