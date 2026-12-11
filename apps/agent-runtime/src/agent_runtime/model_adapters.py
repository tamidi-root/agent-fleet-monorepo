"""How the runtime reaches a model: one adapter per way in, chosen by the provider's type.

Everything else (llm.complete, the tool runner in inner.py, embeddings) asks the adapter, never the provider type:
- direct tokens: the company's own key with the provider's API (Anthropic, OpenAI or an OpenAI-compatible server, Gemini);
- a LiteLLM proxy: the company's gateway, OpenAI-compatible, which holds the provider keys itself;
- platform tokens: the platform's LiteLLM with the agent's own key, prepaid by the company in mana; every call is tagged
  with its part (chat, task, memory) so the company's bill shows where its mana went.

A new way in is one subclass and one line in ADAPTERS.
"""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.request
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .llm import Attachment, Provider, System


class ModelError(Exception):
    pass


#-- which part of the agent's work a call is for: chat (a message turn), task (task work and its tool runner), memory
#-- (extraction, lessons, embeddings). Set by llm.py per call; the platform's LiteLLM counts spend per part.
current_part: ContextVar[str] = ContextVar("current_part", default="chat")

#-- what a provider answers when the company's credit there is used up
OUT_OF_CREDIT_MARKERS = (
    "budget_exceeded",  #-- the platform's LiteLLM: the company's mana is used up
    "credit balance is too low",  #-- Anthropic
    "insufficient_quota",  #-- OpenAI
    "billing",  #-- Gemini: RESOURCE_EXHAUSTED with a billing / quota message
)


#-- what a provider answers when the key's rate limit is hit (requests or tokens a minute)
RATE_LIMIT_MARKERS = ("rate limit", "rate_limit", "too many requests")


def out_of_credit(error: BaseException) -> bool:
    """The provider refused because the company's credit there is used up: the next provider should take over."""
    text = str(error).lower()
    return any(marker in text for marker in OUT_OF_CREDIT_MARKERS) and not rate_limited(error)


def rate_limited(error: BaseException) -> bool:
    """The provider refused because the key hit its rate limit: the next provider takes over for a while."""
    text = str(error).lower()
    if any(marker in text for marker in RATE_LIMIT_MARKERS):
        return True
    return text.startswith("429:") and not any(marker in text for marker in OUT_OF_CREDIT_MARKERS)


def paused(error: BaseException) -> bool:
    """The platform's LiteLLM refused because the company or this agent is blocked (an unpaid bill, a deactivated
    agent): nothing should take over; the agent waits until it is lifted."""
    return "is blocked" in str(error).lower()


@dataclass
class Answer:
    """One call's answer and its tokens, as the provider counted them."""

    text: str
    stop: str
    #-- input tokens not read from or written to the cache, and those that were
    fresh: int = 0
    cache_read: int = 0
    cache_write: int = 0
    output: int = 0
    usage: dict = field(default_factory=dict)


def post(url: str, headers: dict, body: dict, timeout: float = 180) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json", **headers})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise ModelError(f"{error.code}: {error.read().decode()[:400]}") from None


def system_parts(system: System) -> list[str]:
    return [system] if isinstance(system, str) else [part for part in system if part]


def system_text(system: System) -> str:
    return "\n\n".join(system_parts(system))


def attachment_text(item: Attachment) -> str:
    if item.media_type in ("text/csv", "image/svg+xml"):
        return item.data.decode("utf-8", errors="replace")[:20000]
    if item.media_type.endswith("spreadsheetml.sheet"):
        return xlsx_text(item.data)
    return f"({item.media_type}, {len(item.data)} bytes)"


def xlsx_text(data: bytes) -> str:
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


class ModelAdapter:
    """One way to reach models. `call` is one plain completion; `runner_settings` and `embedding_model` are what the tool
    runner (OpenHands, through LiteLLM) and the embedder need to reach the same models."""

    #-- LiteLLM's model prefix for this way in (the tool runner and embeddings go through LiteLLM)
    litellm_prefix = ""
    #-- whether it has an embeddings API the embedder can use
    embeds = False
    #-- how the provider's prompt cache is priced: (write, read) as multiples of the input price
    cache_price = (1.0, 1.0)

    def cache_prices(self, model: str) -> tuple[float, float]:  # noqa: ARG002 - a proxy prices by the model behind it
        return self.cache_price

    def call(self, provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment], max_tokens: int) -> Answer:
        raise NotImplementedError

    def runner_model(self, model: str) -> str:
        if not self.litellm_prefix:
            raise ModelError(f"No agent loop for {type(self).__name__} yet")
        return f"{self.litellm_prefix}/{model}"

    def runner_settings(self, provider: Provider, model: str) -> dict[str, Any]:
        """The LiteLLM model name and credentials for the tool runner (openhands.sdk.LLM)."""
        from pydantic import SecretStr

        return {
            "model": self.runner_model(model),
            **({"api_key": SecretStr(provider.key)} if provider.key else {}),
            **({"base_url": provider.base_url} if provider.base_url else {}),
        }

    def runner_extras(self, llm: Any) -> dict[str, Any]:
        """Settings this way in adds once the runner's LLM knows the model's features (none by default)."""
        return {}

    def embedding_model(self, model: str) -> str:
        if not self.embeds:
            raise ModelError(f"{type(self).__name__} has no embeddings API here")
        return f"{self.litellm_prefix}/{model}"

    def embedding_dimensions(self, dim: int) -> dict[str, int]:
        """The dimension the company chose, for an API that takes one."""
        return {"dimensions": dim}

    def embedding_extras(self) -> dict[str, Any]:
        """What this way in adds to an embeddings request (none by default)."""
        return {}


class AnthropicDirect(ModelAdapter):
    """The company's Anthropic key, Messages API; the stable system prefix is cached (a repeat costs a tenth)."""

    litellm_prefix = "anthropic"
    cache_price = (1.25, 0.1)
    #-- Claude models with adaptive thinking bind each thinking block to the conversation before it. The condenser
    #-- summarises the middle of a long run, so a kept block no longer matches and Anthropic refuses the whole request
    #-- ("bound to a different conversation"): drop such blocks instead (the reasoning they held is lost, the run goes on).
    THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01"

    def call(self, provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment], max_tokens: int) -> Answer:
        if not provider.key:
            raise ModelError("No Anthropic key")
        blocks: list[dict] = [{"type": "text", "text": part} for part in system_parts(system)]
        if blocks:
            blocks[0]["cache_control"] = {"type": "ephemeral"}
        messages = [{"role": turn["role"], "content": turn["text"]} for turn in history] + [{"role": "user", "content": self.content(text, attachments)}]
        data = post((provider.base_url or "https://api.anthropic.com").rstrip("/") + "/v1/messages",
                    {"x-api-key": provider.key, "anthropic-version": "2023-06-01"},
                    {"model": model, "max_tokens": max_tokens, "system": blocks, "messages": messages})
        usage = data.get("usage", {})
        return Answer(
            text="".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text"),
            stop=str(data.get("stop_reason") or ""),
            #-- input_tokens is what wasn't cached: cache reads and writes come on top
            fresh=usage.get("input_tokens", 0), cache_read=usage.get("cache_read_input_tokens") or 0,
            cache_write=usage.get("cache_creation_input_tokens") or 0, output=usage.get("output_tokens", 0), usage=usage,
        )

    @staticmethod
    def content(text: str, attachments: list[Attachment]) -> list[dict]:
        blocks: list[dict] = []
        for item in attachments:
            data = base64.b64encode(item.data).decode()
            if item.media_type in ("image/png", "image/jpeg"):
                blocks.append({"type": "image", "source": {"type": "base64", "media_type": item.media_type, "data": data}})
            elif item.media_type == "application/pdf":
                blocks.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": data}})
            else:
                blocks.append({"type": "text", "text": f"[{item.name}]\n{attachment_text(item)}"})
        blocks.append({"type": "text", "text": text or "(no text)"})
        return blocks

    def runner_extras(self, llm: Any) -> dict[str, Any]:
        if llm._model_features().thinking_mode != "adaptive":
            return {}
        #-- the same thinking object LiteLLM sends, with the binding control added
        return {"extra_headers": {"anthropic-beta": self.THINKING_BINDING_BETA},
                "litellm_extra_body": {"thinking": {"type": "adaptive", "display": "summarized", "block_binding": {"prefix_mismatch_behavior": "drop_block"}}}}


class OpenAICompatible(ModelAdapter):
    """Chat Completions: OpenAI with the company's key, or any server that speaks it (base_url)."""

    litellm_prefix = "openai"
    embeds = True
    #-- OpenAI caches a long enough prefix by itself, reads at a tenth
    cache_price = (1.0, 0.1)
    default_base = "https://api.openai.com"
    path = "/v1/chat/completions"

    def call(self, provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment], max_tokens: int) -> Answer:
        base = (provider.base_url or self.default_base).rstrip("/")
        messages = [{"role": "system", "content": self.system(model, system)}] + [{"role": turn["role"], "content": turn["text"]} for turn in history] \
            + [{"role": "user", "content": self.content(text, attachments)}]
        headers = {"authorization": f"Bearer {provider.key}"} if provider.key else {}
        data = post(base + self.path, headers, {"model": model, "messages": messages, "max_completion_tokens": max_tokens, **self.extra_body()})
        choice = data["choices"][0]
        usage = data.get("usage", {})
        cache_read, cache_write = self.cached(usage)
        prompt = int(usage.get("prompt_tokens", 0))
        return Answer(
            text=choice["message"].get("content") or "", stop=str(choice.get("finish_reason") or ""),
            #-- prompt_tokens includes the cached part
            fresh=max(prompt - cache_read - cache_write, 0), cache_read=cache_read, cache_write=cache_write,
            output=int(usage.get("completion_tokens", 0)), usage=usage,
        )

    def system(self, model: str, system: System) -> str | list[dict]:  # noqa: ARG002 - a subclass may mark a cached prefix
        return system_text(system)

    def extra_body(self) -> dict:
        """What this way in adds to a request's body (none by default)."""
        return {}

    @staticmethod
    def cached(usage: dict) -> tuple[int, int]:
        return int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0), 0

    @staticmethod
    def content(text: str, attachments: list[Attachment]) -> list[dict] | str:
        if not attachments:
            return text
        parts: list[dict] = []
        for item in attachments:
            if item.media_type in ("image/png", "image/jpeg"):
                parts.append({"type": "image_url", "image_url": {"url": f"data:{item.media_type};base64,{base64.b64encode(item.data).decode()}"}})
            else:
                parts.append({"type": "text", "text": f"[{item.name}]\n{attachment_text(item)}"})
        parts.append({"type": "text", "text": text or "(no text)"})
        return parts


class GeminiDirect(OpenAICompatible):
    """The company's Gemini key, through Gemini's OpenAI-compatible endpoint."""

    litellm_prefix = "gemini"
    cache_price = (1.0, 0.25)
    default_base = "https://generativelanguage.googleapis.com/v1beta/openai"
    path = "/chat/completions"


class LiteLLMProxy(OpenAICompatible):
    """The company's LiteLLM proxy: OpenAI-compatible, the provider keys stay in the proxy. The model names are the proxy's.
    For a Claude model behind it, the stable system prefix is marked for caching (LiteLLM passes it on), and the cache
    tokens come back as Anthropic counts them."""

    litellm_prefix = "litellm_proxy"

    def call(self, provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment], max_tokens: int) -> Answer:
        if not provider.base_url:
            raise ModelError("A LiteLLM proxy needs its URL")
        return super().call(provider, model, system, history, text, attachments, max_tokens)

    def system(self, model: str, system: System) -> str | list[dict]:
        parts = system_parts(system)
        if "claude" not in model.lower() or not parts:
            return system_text(system)
        blocks: list[dict] = [{"type": "text", "text": part} for part in parts]
        blocks[0]["cache_control"] = {"type": "ephemeral"}
        return blocks

    @staticmethod
    def cached(usage: dict) -> tuple[int, int]:
        read = usage.get("cache_read_input_tokens")
        if read is None:
            read = (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
        return int(read or 0), int(usage.get("cache_creation_input_tokens") or 0)

    def embedding_dimensions(self, dim: int) -> dict[str, int]:  # noqa: ARG002 - the proxy's model is taken as it is
        return {}

    #-- a model behind the proxy is priced as its maker prices cache reads and writes: a Claude model as Anthropic does
    #-- (the proxy passes our cache markers on and reports Anthropic's cache tokens); any other at full price
    cache_price = (1.0, 1.0)

    def cache_prices(self, model: str) -> tuple[float, float]:
        return AnthropicDirect.cache_price if "claude" in model.lower() else self.cache_price

    #-- a Claude model behind the proxy binds its thinking blocks the same way: the proxy passes the thinking object on
    #-- as it is and forwards anthropic-beta headers, so a long run's condensed history drops the blocks it cut off
    def runner_extras(self, llm: Any) -> dict[str, Any]:
        return AnthropicDirect().runner_extras(llm) if "claude" in str(llm.model).lower() else {}


class PlatformTokens(LiteLLMProxy):
    """The platform's LiteLLM with the agent's own key (the company prepays in mana). Like the company's proxy, plus a tag
    per call with its part, which the platform reads back for the company's bill."""

    def call(self, provider: Provider, model: str, system: System, history: list[dict], text: str, attachments: list[Attachment], max_tokens: int) -> Answer:
        if not provider.key:
            raise ModelError("No platform key for this agent yet")
        return super().call(provider, model, system, history, text, attachments, max_tokens)

    def extra_body(self) -> dict:
        return {"metadata": {"tags": [f"part:{current_part.get()}"]}}

    def runner_extras(self, llm: Any) -> dict[str, Any]:
        extras = super().runner_extras(llm)
        #-- the tool runner is task work
        return {**extras, "litellm_extra_body": {**extras.get("litellm_extra_body", {}), "metadata": {"tags": ["part:task"]}}}

    def embedding_extras(self) -> dict[str, Any]:
        return {"extra_body": {"metadata": {"tags": ["part:memory"]}}}


ADAPTERS: dict[str, ModelAdapter] = {
    "ANTHROPIC": AnthropicDirect(),
    "OPENAI": OpenAICompatible(),
    "GEMINI": GeminiDirect(),
    "LITELLM": LiteLLMProxy(),
    "PLATFORM": PlatformTokens(),
}


def adapter_for(provider_type: str) -> ModelAdapter:
    try:
        return ADAPTERS[provider_type]
    except KeyError:
        raise ModelError(f"No way to reach {provider_type} models") from None
