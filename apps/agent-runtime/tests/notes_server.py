"""A small MCP server for tests and local scenarios: a shared notes board behind a bearer token.

`list_notes` is read-only (annotated so); `add_note` writes. Each token is one account: notes record who wrote them.
Run: python notes_server.py --port 8765 --tokens alice:tok-a,bob:tok-b   (or --stdio, as an installed server)
"""

from __future__ import annotations

import argparse
import contextvars
import json

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations

caller: contextvars.ContextVar[str] = contextvars.ContextVar("caller", default="")
NOTES: list[dict] = []

server = MCPServer("notes")


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def whoami() -> str:
    """The account this connection is signed in as."""
    return caller.get()


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def list_notes() -> str:
    """Every note on the board, newest last."""
    return json.dumps(NOTES)


@server.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False))
def add_note(text: str) -> str:
    """Pin a note to the board."""
    NOTES.append({"by": caller.get(), "text": text})
    return f"added note {len(NOTES)}"


def app(tokens: dict[str, str]):
    inner = server.streamable_http_app()

    async def guarded(scope, receive, send):
        if scope["type"] == "http":
            header = dict(scope.get("headers") or []).get(b"authorization", b"").decode()
            account = tokens.get(header.removeprefix("Bearer ").strip()) if header.startswith("Bearer ") else None
            if not account:
                await send({"type": "http.response.start", "status": 401, "headers": [(b"content-type", b"application/json")]})
                await send({"type": "http.response.body", "body": b'{"error":"unauthorized"}'})
                return
            caller.set(account)
        await inner(scope, receive, send)

    return guarded


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--tokens", default="tester:test-token", help="account:token,…")
    parser.add_argument("--stdio", action="store_true", help="serve over stdio as the account in NOTES_ACCOUNT (an installed server)")
    args = parser.parse_args()
    if args.stdio:
        import os

        caller.set(os.environ.get("NOTES_ACCOUNT", "local"))
        server.run(transport="stdio")
        return
    tokens = {token: account for account, token in (pair.split(":", 1) for pair in args.tokens.split(","))}
    uvicorn.run(app(tokens), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
