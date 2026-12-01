"""The first-party bridge in every packaged MCP server image (design/connectors-plan.md §6.5).

It starts the image's stdio MCP server and serves it over streamable HTTP at http://127.0.0.1:<port>/mcp. The image
runs in its agent container's network namespace, so only that agent reaches it.

  FLEET_MCP_COMMAND   the server's command line (JSON list, or a plain command)
  FLEET_MCP_PORT      the port (fleet-host picks it per agent)
  FLEET_MCP_ENV       names of extra environment variables passed to the server (comma-separated; its credential)
"""

from __future__ import annotations

import json
import os
import shlex

from fastmcp.server import create_proxy


def command() -> list[str]:
    raw = os.environ["FLEET_MCP_COMMAND"].strip()
    return json.loads(raw) if raw.startswith("[") else shlex.split(raw)


def main() -> None:
    argv = command()
    passed = [name.strip() for name in os.environ.get("FLEET_MCP_ENV", "").split(",") if name.strip()]
    env = {name: os.environ[name] for name in [*passed, "PATH", "HOME"] if name in os.environ}
    proxy = create_proxy({"mcpServers": {"server": {"command": argv[0], "args": argv[1:], "env": env, "cwd": os.environ.get("FLEET_MCP_CWD", "/")}}}, name="fleet-bridge")
    proxy.run(transport="http", host="127.0.0.1", port=int(os.environ.get("FLEET_MCP_PORT", "8800")), path="/mcp")


if __name__ == "__main__":
    main()
