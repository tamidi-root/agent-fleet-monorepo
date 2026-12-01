"""Model calls with the company's own key (no platform gateway): Anthropic, OpenAI, or an OpenAI-compatible proxy.

Which model for which step follows the `model-selection` system skill (agent-runtime-plan.md §13.5): a small model for
extraction and triage, the balanced model for replies and work, the largest only for hard reasoning, always from the
models the owner allowed. The runtime enforces the allow-list and meters spend.
"""

from __future__ import annotations

import base64
import json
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


def complete(provider: Provider, model: str, system: str, history: list[dict], text: str, attachments: list[Attachment] | None = None, max_tokens: int = 1500) -> Reply:
    """history: [{"role": "user"|"assistant", "text": str}] oldest first; the new user turn is text + attachments."""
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
            {"model": model, "max_tokens": max_tokens, "system": system, "messages": messages},
        )
        out = "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")
        usage = data.get("usage", {})
        tokens_in, tokens_out = usage.get("input_tokens", 0), usage.get("output_tokens", 0)
    else:
        base = (provider.base_url or "https://api.openai.com").rstrip("/")
        messages = [{"role": "system", "content": system}] + [{"role": turn["role"], "content": turn["text"]} for turn in history] + [{"role": "user", "content": _openai_content(text, attachments)}]
        headers = {"authorization": f"Bearer {provider.key}"} if provider.key else {}
        data = _post(f"{base}/v1/chat/completions", headers, {"model": model, "messages": messages, "max_completion_tokens": max_tokens})
        out = data["choices"][0]["message"].get("content") or ""
        usage = data.get("usage", {})
        tokens_in, tokens_out = usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0)
    price_in, price_out = _price(model)
    return Reply(text=out.strip(), model=model, cost_usd=(tokens_in * price_in + tokens_out * price_out) / 1_000_000, usage=usage)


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


def complete_json(provider: Provider, model: str, system: str, text: str, max_tokens: int = 2000) -> tuple[dict, float]:
    """One structured answer, checked by the caller; one retry when the JSON doesn't parse."""
    cost = 0.0
    prompt = text
    last = ""
    for _ in range(2):
        reply = complete(provider, model, system + "\n\nAnswer with one JSON object only.", [], prompt, max_tokens=max_tokens)
        cost += reply.cost_usd
        last = reply.text
        try:
            return parse_json(reply.text), cost
        except ModelError as error:
            cut = reply.usage.get("output_tokens", reply.usage.get("completion_tokens", 0)) >= max_tokens
            prompt = f"{text}\n\nYour previous answer was not valid JSON ({'it was cut off: be much shorter' if cut else error}). Answer with one JSON object only."
    raise ModelError(f"No valid JSON after a retry ({model}): {last[:300]!r}")


@dataclass
class Tool:
    name: str
    description: str
    schema: dict
    #-- returns the observation text; raise StopTool(result) to end the loop with a result
    run: Callable[[dict], str]


class StopTool(Exception):
    def __init__(self, result: dict) -> None:
        super().__init__("done")
        self.result = result


def run_tools(provider: Provider, model: str, system: str, task: str, tools: list[Tool], max_turns: int = 30, on_turn: Callable[[int], None] | None = None) -> tuple[dict | None, float]:
    """The inner loop: the model calls tools until one of them ends it (hand-in, review). Returns that tool's result
    (None when the turns ran out) and the cost. Anthropic tool use, or OpenAI-compatible function calling."""
    if model not in provider.models:
        raise ModelError(f"{model} isn't allowed for {provider.type}")
    by_name = {tool.name: tool for tool in tools}
    cost = 0.0

    def call(name: str, args: dict) -> str:
        tool = by_name.get(name)
        if not tool:
            return f"Unknown tool {name}"
        try:
            return str(tool.run(args))[:12000]
        except StopTool:
            raise
        except Exception as error:  # noqa: BLE001 - the model sees the failure and can try again
            return f"Error: {error}"

    if provider.type == "ANTHROPIC":
        if not provider.key:
            raise ModelError("No Anthropic key")
        url = (provider.base_url or "https://api.anthropic.com").rstrip("/") + "/v1/messages"
        headers = {"x-api-key": provider.key, "anthropic-version": "2023-06-01"}
        specs = [{"name": t.name, "description": t.description, "input_schema": t.schema} for t in tools]
        messages: list[dict] = [{"role": "user", "content": task}]
        for turn in range(max_turns):
            if on_turn:
                on_turn(turn)
            data = _post(url, headers, {"model": model, "max_tokens": 4000, "system": system, "tools": specs, "messages": messages})
            usage = data.get("usage", {})
            price_in, price_out = _price(model)
            cost += (usage.get("input_tokens", 0) * price_in + usage.get("output_tokens", 0) * price_out) / 1_000_000
            content = data.get("content", [])
            messages.append({"role": "assistant", "content": content})
            uses = [block for block in content if block.get("type") == "tool_use"]
            if not uses:
                messages.append({"role": "user", "content": "Use the tools to continue; finish with the tool that hands in or submits your result."})
                continue
            results = []
            for use in uses:
                try:
                    out = call(use["name"], use.get("input") or {})
                except StopTool as stop:
                    return stop.result, cost
                results.append({"type": "tool_result", "tool_use_id": use["id"], "content": out})
            messages.append({"role": "user", "content": results})
        return None, cost

    base = (provider.base_url or "https://api.openai.com").rstrip("/")
    headers = {"authorization": f"Bearer {provider.key}"} if provider.key else {}
    specs = [{"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.schema}} for t in tools]
    messages = [{"role": "system", "content": system}, {"role": "user", "content": task}]
    for turn in range(max_turns):
        if on_turn:
            on_turn(turn)
        data = _post(f"{base}/v1/chat/completions", headers, {"model": model, "messages": messages, "tools": specs, "max_completion_tokens": 4000})
        usage = data.get("usage", {})
        price_in, price_out = _price(model)
        cost += (usage.get("prompt_tokens", 0) * price_in + usage.get("completion_tokens", 0) * price_out) / 1_000_000
        message = data["choices"][0]["message"]
        messages.append(message)
        calls = message.get("tool_calls") or []
        if not calls:
            messages.append({"role": "user", "content": "Use the tools to continue; finish with the tool that hands in or submits your result."})
            continue
        for item in calls:
            try:
                args = json.loads(item["function"].get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            try:
                out = call(item["function"]["name"], args)
            except StopTool as stop:
                return stop.result, cost
            messages.append({"role": "tool", "tool_call_id": item["id"], "content": out})
    return None, cost
