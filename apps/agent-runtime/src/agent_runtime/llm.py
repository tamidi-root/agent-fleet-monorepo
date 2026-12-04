"""Model calls with the company's own key (no platform gateway): Anthropic, OpenAI, or an OpenAI-compatible proxy.

Which model for which step follows the `model-selection` system skill (agent-runtime-plan.md §13.5): a small model for
extraction and triage, the balanced model for replies and work, the largest only for hard reasoning, always from the
models the owner allowed. The runtime enforces the allow-list and meters spend.
"""

from __future__ import annotations

import base64
import json
import sys
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field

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


class ModelError(Exception):
    pass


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


def _record(step: str, model: str, provider_type: str, fresh: int, cache_read: int, cache_write: int, output: int) -> float:
    prompt = fresh + cache_read + cache_write
    cost = token_cost(provider_type, model, prompt, cache_read, cache_write, output)
    if on_usage:
        try:
            on_usage({"step": step, "model": model, "input": prompt, "cache_read": cache_read, "cache_write": cache_write, "output": output, "cost_usd": cost})
        except Exception:  # noqa: BLE001 - metering never breaks a call
            pass
    return cost


def system_text(system: System) -> str:
    return system if isinstance(system, str) else "\n\n".join(part for part in system if part)


def _anthropic_system(system: System) -> list[dict]:
    """The system prompt as blocks, the stable prefix marked for caching (a repeat of it costs a tenth)."""
    parts = [system] if isinstance(system, str) else [part for part in system if part]
    blocks: list[dict] = [{"type": "text", "text": part} for part in parts]
    if blocks:
        blocks[0]["cache_control"] = {"type": "ephemeral"}
    return blocks


@dataclass
class Provider:
    type: str
    models: list[str]
    key: str | None = None
    base_url: str | None = None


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


#-- prompt caching (provider type → cache write and cache read, as multiples of the input price)
CACHE_PRICE = {"ANTHROPIC": (1.25, 0.1), "OPENAI": (1.0, 0.1), "GEMINI": (1.0, 0.25)}


def token_cost(provider_type: str, model: str, prompt: int, cache_read: int, cache_write: int, completion: int) -> float:
    """USD for one run's tokens, with the provider's cache discount (an unknown provider gets no discount)."""
    price_in, price_out = _price(model)
    write, read = CACHE_PRICE.get(provider_type, (1.0, 1.0))
    fresh = max(prompt - cache_read - cache_write, 0)
    return (fresh * price_in + cache_write * price_in * write + cache_read * price_in * read + completion * price_out) / 1_000_000


def _price(model: str) -> tuple[float, float]:
    for hint, price in PRICES.items():
        if hint in model:
            return price
    return PRICES["sonnet"]


def _post(url: str, headers: dict, body: dict, timeout: float = 180) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json", **headers})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise ModelError(f"{error.code}: {error.read().decode()[:400]}") from None


def _anthropic_content(text: str, attachments: list[Attachment]) -> list[dict]:
    blocks: list[dict] = []
    for item in attachments:
        data = base64.b64encode(item.data).decode()
        if item.media_type in ("image/png", "image/jpeg"):
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": item.media_type, "data": data}})
        elif item.media_type == "application/pdf":
            blocks.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": data}})
        else:
            blocks.append({"type": "text", "text": f"[{item.name}]\n{_as_text(item)}"})
    blocks.append({"type": "text", "text": text or "(no text)"})
    return blocks


def _openai_content(text: str, attachments: list[Attachment]) -> list[dict] | str:
    if not attachments:
        return text
    parts: list[dict] = []
    for item in attachments:
        if item.media_type in ("image/png", "image/jpeg"):
            parts.append({"type": "image_url", "image_url": {"url": f"data:{item.media_type};base64,{base64.b64encode(item.data).decode()}"}})
        else:
            parts.append({"type": "text", "text": f"[{item.name}]\n{_as_text(item)}"})
    parts.append({"type": "text", "text": text or "(no text)"})
    return parts


def _as_text(item: Attachment) -> str:
    if item.media_type in ("text/csv", "image/svg+xml"):
        return item.data.decode("utf-8", errors="replace")[:20000]
    if item.media_type.endswith("spreadsheetml.sheet"):
        return _xlsx_text(item.data)
    return f"({item.media_type}, {len(item.data)} bytes)"


def _xlsx_text(data: bytes) -> str:
    """Cells of the first sheets as tab-separated text (shared strings resolved), without extra libraries."""
    import io
    import re
    import zipfile

    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        strings: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            xml = archive.read("xl/sharedStrings.xml").decode("utf-8", errors="replace")
            strings = [re.sub(r"<[^>]+>", "", item) for item in re.findall(r"<si>(.*?)</si>", xml, re.S)]
        out: list[str] = []
        sheets = sorted(name for name in archive.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml", name))
        for name in sheets[:3]:
            xml = archive.read(name).decode("utf-8", errors="replace")
            for row in re.findall(r"<row[^>]*>(.*?)</row>", xml, re.S)[:500]:
                cells = []
                for attrs, value in re.findall(r"<c([^>]*)>(?:.*?<v>(.*?)</v>)?.*?</c>", row, re.S):
                    cells.append(strings[int(value)] if 't="s"' in attrs and value.isdigit() and int(value) < len(strings) else value)
                out.append("\t".join(cells))
        return "\n".join(out)[:20000]
    except Exception as error:  # noqa: BLE001 - an unreadable sheet is described, not fatal
        return f"(spreadsheet could not be read: {error})"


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
    attachments = attachments or []
    if provider.type == "ANTHROPIC":
        if not provider.key:
            raise ModelError("No Anthropic key")
        messages = [{"role": turn["role"], "content": turn["text"]} for turn in history] + [{"role": "user", "content": _anthropic_content(text, attachments)}]
        data = _post(
            (provider.base_url or "https://api.anthropic.com").rstrip("/") + "/v1/messages",
            {"x-api-key": provider.key, "anthropic-version": "2023-06-01"},
            {"model": model, "max_tokens": max_tokens, "system": _anthropic_system(system), "messages": messages},
        )
        out = "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")
        usage = data.get("usage", {})
        #-- input_tokens is what wasn't cached: cache reads and writes come on top
        fresh, cache_read, cache_write = usage.get("input_tokens", 0), usage.get("cache_read_input_tokens") or 0, usage.get("cache_creation_input_tokens") or 0
        tokens_out = usage.get("output_tokens", 0)
        stop = str(data.get("stop_reason") or "")
    else:
        base = (provider.base_url or "https://api.openai.com").rstrip("/")
        messages = [{"role": "system", "content": system_text(system)}] + [{"role": turn["role"], "content": turn["text"]} for turn in history] + [{"role": "user", "content": _openai_content(text, attachments)}]
        headers = {"authorization": f"Bearer {provider.key}"} if provider.key else {}
        data = _post(f"{base}/v1/chat/completions", headers, {"model": model, "messages": messages, "max_completion_tokens": max_tokens})
        out = data["choices"][0]["message"].get("content") or ""
        stop = str(data["choices"][0].get("finish_reason") or "")
        usage = data.get("usage", {})
        #-- OpenAI caches a long enough prefix by itself; prompt_tokens includes the cached part
        cache_read, cache_write = int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0), 0
        fresh, tokens_out = usage.get("prompt_tokens", 0) - cache_read, usage.get("completion_tokens", 0)
    cost = _record(step, model, provider.type, fresh, cache_read, cache_write, tokens_out)
    return Reply(text=out.strip(), model=model, cost_usd=cost, usage=usage, stop=stop)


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
