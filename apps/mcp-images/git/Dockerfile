# A packaged local MCP server (design/connectors-plan.md §6.5): mcp-server-git behind the first-party bridge.
# fleet-host runs it beside one agent, in that agent's network namespace, with the agent's work directory at
# /fleet/work (the paths the agent uses). Published signed; fleet-host runs it by digest.
# Build from apps/mcp-images: docker build -f git/Dockerfile -t ghcr.io/tamidi/fleet-mcp-git .
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* \
    && git config --system --add safe.directory '*'
RUN python -m venv /opt/bridge && /opt/bridge/bin/pip install --no-cache-dir fastmcp==4.2.6
RUN python -m venv /opt/server && /opt/server/bin/pip install --no-cache-dir mcp-server-git==2026.11.27

COPY bridge/bridge.py /opt/bridge/bridge.py

ENV FLEET_MCP_COMMAND='["/opt/server/bin/mcp-server-git"]' \
    FLEET_MCP_PORT=8800 \
    PYTHONUNBUFFERED=1
ENTRYPOINT ["/opt/bridge/bin/python", "/opt/bridge/bridge.py"]
