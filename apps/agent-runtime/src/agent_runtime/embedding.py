"""Embeddings for the hot store's vectors (design/agent-runtime-plan.md §6), with the company's chosen model.

LOCAL is multilingual-e5-small (384 dimensions; English and Vietnamese), int8-quantised ONNX run by fastembed on the
agent's computer: its files are baked into the runtime image (`python embedding.py --bake`, run by the Dockerfile),
so nothing is downloaded at runtime and no text leaves the computer. PROVIDER is the company's AI provider (OpenAI,
Gemini or a LiteLLM proxy), charged to the agent's budget.

This file imports nothing from the package: the Dockerfile runs it on its own, before the rest of the code is copied.
"""

from __future__ import annotations

import math
import os
import sys
from collections.abc import Callable

LOCAL_MODEL = "multilingual-e5-small"
LOCAL_DIM = 384
_HF_REPO = "intfloat/multilingual-e5-small"
#-- int8: agrees with the fp32 model at 0.99+ cosine, a quarter of its size (118MB), and faster
_HF_FILE = "onnx/model_qint8_avx512_vnni.onnx"
CACHE_DIR = os.environ.get("FLEET_EMBED_CACHE", "/opt/models")

#-- USD per million input tokens
PROVIDER_PRICES = {"text-embedding-3-small": 0.02, "text-embedding-3-large": 0.13, "gemini-embedding-001": 0.15}


class EmbedError(Exception):
    pass


def normalized(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(value * value for value in vector)) or 1.0
    return [value / norm for value in vector]


class Embedder:
    """Unit vectors for passages (what is stored) and queries (what is searched with)."""

    model: str
    dim: int

    def embed(self, texts: list[str], query: bool = False) -> list[list[float]]:
        raise NotImplementedError


_registered = False


class LocalEmbedder(Embedder):
    def __init__(self, cache_dir: str = CACHE_DIR, offline: bool = True) -> None:
        self.model, self.dim = LOCAL_MODEL, LOCAL_DIM
        self.cache_dir = cache_dir
        self.offline = offline
        self._engine = None

    def _load(self):
        global _registered
        if self._engine is None:
            try:
                from fastembed import TextEmbedding
                from fastembed.common.model_description import ModelSource, PoolingType
            except ImportError as error:
                raise EmbedError("fastembed isn't installed") from error
            if not _registered:
                TextEmbedding.add_custom_model(
                    model=_HF_REPO, pooling=PoolingType.MEAN, normalization=True, sources=ModelSource(hf=_HF_REPO), dim=LOCAL_DIM, model_file=_HF_FILE,
                )
                _registered = True
            try:
                #-- two threads: the agent's computer runs other agents and their work too
                self._engine = TextEmbedding(_HF_REPO, cache_dir=self.cache_dir, threads=2, local_files_only=self.offline)
            except Exception as error:  # noqa: BLE001 - a missing model means no vectors, not a dead agent
                raise EmbedError(f"the local embedding model isn't available: {error}") from error
        return self._engine

    def embed(self, texts: list[str], query: bool = False) -> list[list[float]]:
        if not texts:
            return []
        #-- e5 is trained with these prefixes
        prefix = "query: " if query else "passage: "
        engine = self._load()
        return [normalized([float(value) for value in vector]) for vector in engine.embed([prefix + text for text in texts], batch_size=32)]


class ProviderEmbedder(Embedder):
    """The company's AI provider's embeddings API, through LiteLLM; the cost goes to `spend`."""

    def __init__(self, provider_type: str, model: str, dim: int, key: str | None, base_url: str | None, spend: Callable[[float], None]) -> None:
        from .model_adapters import ModelError, adapter_for

        try:
            self.adapter = adapter_for(provider_type)
            self.adapter.embedding_model(model)
        except ModelError as error:
            raise EmbedError(f"{provider_type} has no embeddings API here") from error
        self.provider_type, self.model, self.dim = provider_type, model, dim
        self.key, self.base_url, self.spend = key, base_url, spend

    def embed(self, texts: list[str], query: bool = False) -> list[list[float]]:  # noqa: ARG002 - these models take no prefix
        if not texts:
            return []
        import litellm

        try:
            response = litellm.embedding(
                model=self.adapter.embedding_model(self.model),
                input=texts,
                **({"api_key": self.key} if self.key else {}),
                **({"api_base": self.base_url} if self.base_url else {}),
                #-- the dimension the company chose (Gemini's default is larger); a LiteLLM proxy's model is taken as it is
                **self.adapter.embedding_dimensions(self.dim),
                timeout=60,
            )
        except Exception as error:  # noqa: BLE001 - LiteLLM raises its own types per provider
            raise EmbedError(f"the provider's embeddings failed: {error}") from error
        vectors = [normalized([float(value) for value in item["embedding"]]) for item in response.data]
        if any(len(vector) != self.dim for vector in vectors):
            raise EmbedError(f"{self.model} returned vectors of another size than {self.dim}")
        usage = getattr(response, "usage", None)
        tokens = getattr(usage, "prompt_tokens", None) or sum(len(text) // 4 + 1 for text in texts)
        self.spend(tokens * PROVIDER_PRICES.get(self.model, 0.1) / 1_000_000)
        return vectors


def bake() -> None:
    """Downloads the local model into the image and checks it embeds (a broken build for one platform fails here)."""
    embedder = LocalEmbedder(offline=False)
    query, near, far = embedder.embed(["Who owns the billing service?"], query=True) + embedder.embed(["Minh maintains the billing service", "Lan prefers short reports"])
    close, other = sum(a * b for a, b in zip(query, near)), sum(a * b for a, b in zip(query, far))
    if len(query) != LOCAL_DIM or close <= other:
        sys.exit(f"the local embedding model gives wrong results ({close:.3f} vs {other:.3f})")
    print(f"{LOCAL_MODEL} ready in {CACHE_DIR}: {close:.3f} vs {other:.3f}")


if __name__ == "__main__" and "--bake" in sys.argv:
    bake()
