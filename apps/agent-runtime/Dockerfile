# The agent's runtime container (design/agent-runtime-plan.md §1): the loop, model calls, memory engine. It runs as root
# inside its own container (a user namespace on the host, design §8.1) and reaches fleet-host only through the key
# socket mounted at /run/fleet; its state lives on the /fleet volume.
FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git curl ca-certificates tmux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/agent-runtime
COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .

# OpenHands: no banner, warnings only in the container's log (task content stays out of it)
ENV FLEET_STATE=/fleet PYTHONUNBUFFERED=1 OPENHANDS_SUPPRESS_BANNER=1 LOG_LEVEL=WARNING
VOLUME /fleet
CMD ["agent-runtime"]
