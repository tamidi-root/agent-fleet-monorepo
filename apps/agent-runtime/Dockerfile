# The agent's runtime container (design/agent-runtime-plan.md §1): the loop, model calls, memory engine. It runs as root
# inside its own container (a user namespace on the host, design §8.1) and reaches fleet-host only through the key
# socket mounted at /run/fleet; its state lives on the /fleet volume.
FROM python:3.12-slim

# a browser for every agent (OpenHands' browser tools find /usr/bin/chromium; headless, no sandbox as the container's root),
# and a virtual sound card it plays into (PulseAudio): the owner may hear the page in a browser hand-over (sound.py)
RUN apt-get update \
    && apt-get install -y --no-install-recommends git curl ca-certificates tmux dnsutils chromium fonts-liberation pulseaudio pulseaudio-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/agent-runtime

# Memory's local embedding model, before the code: this layer is rebuilt only when the model changes. Baking it embeds
# a test sentence, so a platform where the model doesn't work fails here instead of at runtime.
ENV FLEET_EMBED_CACHE=/opt/models
RUN pip install --no-cache-dir "fastembed==0.9.1" "sqlite-vec==0.1.9"
COPY src/agent_runtime/embedding.py /tmp/embedding.py
RUN python /tmp/embedding.py --bake && rm /tmp/embedding.py

# The dependencies in a layer of their own: rebuilt only when pyproject.toml changes, so a code change (the next layer)
# doesn't reinstall them, which under arm64 emulation in CI takes most of the build.
COPY pyproject.toml ./
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']))" > /tmp/requirements.txt \
    && pip install --no-cache-dir -r /tmp/requirements.txt \
    && rm /tmp/requirements.txt
COPY src ./src
RUN pip install --no-cache-dir --no-deps .

# OpenHands: no banner, warnings only in the container's log (task content stays out of it); the embedding model is
# never fetched at runtime
ENV FLEET_STATE=/fleet PYTHONUNBUFFERED=1 OPENHANDS_SUPPRESS_BANNER=1 LOG_LEVEL=WARNING HF_HUB_OFFLINE=1
# the commit it was built from, reported with the version (empty for a local build without --build-arg)
ARG FLEET_RUNTIME_BUILD=
ENV FLEET_RUNTIME_BUILD=$FLEET_RUNTIME_BUILD
VOLUME /fleet
CMD ["agent-runtime"]
