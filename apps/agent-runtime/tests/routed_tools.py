"""Our run tools as a test with OpenHands faked sees them (inner._custom_tool registers each once and routes its calls to
the run of the conversation that made them): by name, each calling the run of the latest conversation."""

from collections.abc import Callable
from typing import Any

from agent_runtime import inner


class RoutedTools(dict):
    def __init__(self, latest: Callable[[], Any]) -> None:
        super().__init__()
        self.latest = latest

    def custom_tool(self, name: str, fields: dict, optional: dict) -> str:  # noqa: ARG002 - _custom_tool's signature
        self[name] = name
        return f"fleet_{name}"

    def __getitem__(self, name: str) -> Callable[[dict], str]:
        if name not in self:
            raise KeyError(name)

        def call(args: dict) -> str:
            session = inner.routed(self.latest().kwargs["conversation_id"])
            assert session is not None, "the conversation's run is gone"
            return session.call(name, args)

        return call
