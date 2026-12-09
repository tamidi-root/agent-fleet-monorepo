# The agent's runtime container (design/agent-runtime-plan.md §1): the loop, model calls, memory engine. It runs as root
# inside its own container (a user namespace on the host, design §8.1) and reaches fleet-host only through the key
# socket mounted at /run/fleet (0600: root only); its state lives on the /fleet volume. What the model runs (its terminal,
# the MCP servers it starts) runs as the unprivileged user `agent` (agent_user.py).
FROM python:3.12-slim

# a browser for every agent (OpenHands' browser tools find /usr/bin/chromium; headless, no sandbox as the container's root),
# and a virtual sound card it plays into (PulseAudio): the owner may hear the page in a browser hand-over (sound.py)
RUN apt-get update \
    && apt-get install -y --no-install-recommends git curl ca-certificates tmux dnsutils chromium fonts-liberation pulseaudio pulseaudio-utils \
    && rm -rf /var/lib/apt/lists/*

# The browser never signs in to Google itself: signed in to a Google site, Chrome links the account to the browser, and with
# no key store in a container it can't keep that link, so at its next start it signs the site out too (an agent would lose
# every Google sign-in a hand-over gave it). Sign-ins on Google's sites themselves are unaffected and stay.
RUN mkdir -p /etc/chromium/policies/managed \
    && printf '{"BrowserSignin": 0}\n' > /etc/chromium/policies/managed/fleet.json

# A software team's tools, baked in: the agent's terminal isn't root, so it can't apt-get them itself (request_install
# asks the owner for anything else). Editing and network tools, media processing, database clients, jq; GitHub's gh
# from its own apt repository; zip and a C toolchain (native npm and pip packages compile on install); Node.js LTS with corepack (yarn, pnpm) and mongosh; yq; and
# the Azure CLI for Azure DevOps only (az login, az devops/repos/boards/pipelines/artifacts): az's core and the
# azure-devops extension, without the other services' SDKs and commands (70 MB instead of 730). Microsoft has no apt
# repository for this Debian, so it is pip-installed in a venv of its own.
ARG TARGETARCH
ARG YQ_VERSION=v4.54.3
ARG AZURE_CLI_VERSION=2.94.0
ENV AZURE_EXTENSION_DIR=/opt/azure-cli-extensions
RUN apt-get update \
    && apt-get install -y --no-install-recommends gnupg \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        gh nodejs \
        nano vim-tiny less wget iputils-ping netcat-openbsd openssh-client rsync procps \
        ffmpeg imagemagick sox \
        jq postgresql-client default-mysql-client sqlite3 \
        zip unzip build-essential make pkg-config \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && npm install -g mongosh && npm cache clean --force \
    && curl -fsSL "https://github.com/mikefarah/yq/releases/download/${YQ_VERSION}/yq_linux_${TARGETARCH:-amd64}" -o /usr/local/bin/yq \
    && chmod +x /usr/local/bin/yq \
    && python -m venv /opt/azure-cli \
    && /opt/azure-cli/bin/pip install --no-cache-dir "azure-cli-core==${AZURE_CLI_VERSION}" python-dateutil msrest azure-common six \
    && /opt/azure-cli/bin/pip install --no-cache-dir --no-deps "azure-cli==${AZURE_CLI_VERSION}" \
    && find /opt/azure-cli/lib/python3.12/site-packages/azure/cli/command_modules -mindepth 1 -maxdepth 1 -type d \
        ! -name extension ! -name profile ! -name config ! -name util -exec rm -rf {} + \
    && ln -s /opt/azure-cli/bin/az /usr/local/bin/az \
    && az extension add --name azure-devops --only-show-errors \
    && find /opt/azure-cli /opt/azure-cli-extensions -name __pycache__ -prune -exec rm -rf {} +

# The agent's own user, its home on the volume (MCP servers keep their sign-ins there). Its terminal is an interactive
# bash that tmux starts as root: the first thing it does is become `agent`, before it reads a command, and it stops if it
# can't. FLEET_ROOT_SHELL=1 keeps root, for a person with `docker exec -e FLEET_ROOT_SHELL=1 -it … bash`.
RUN useradd --uid 10001 --user-group --home-dir /fleet/home --no-create-home --shell /bin/bash agent \
    && { echo 'if [ "$(id -u)" = 0 ] && [ -z "$FLEET_ROOT_SHELL" ]; then exec runuser -u agent -- /bin/bash; exit 1; fi'; cat /etc/bash.bashrc; } > /tmp/bash.bashrc \
    && mv /tmp/bash.bashrc /etc/bash.bashrc

WORKDIR /opt/agent-runtime

# Memory's local embedding model, before the code: this layer is rebuilt only when the model changes. Baking it embeds
# a test sentence, so a platform where the model doesn't work fails here instead of at runtime.
ENV FLEET_EMBED_CACHE=/opt/models
RUN pip install --no-cache-dir "fastembed==0.9.1" "sqlite-vec==0.1.9"
COPY src/agent_runtime/embedding.py /tmp/embedding.py
RUN python /tmp/embedding.py --bake && rm /tmp/embedding.py

# Docling, for knowledge files (docs/shared-memory-plan.md, "Knowledge files"): PDF, Word, Excel and images become
# Markdown on the agent's computer, images and scanned pages through OCR. The CPU-only build of torch (the default pulls
# in CUDA, several GB more), and only the models these types need (layout, tables, RapidOCR), in layers of their own
# before the code: rebuilt only when Docling's version changes. The ONNX copy of the layout model is removed: Docling
# uses the PyTorch one. Never downloaded at runtime (HF_HUB_OFFLINE=1 below).
ARG DOCLING_VERSION=2.156.0
ENV DOCLING_ARTIFACTS_PATH=/opt/docling-models
# transformers 4: its 5.x needs huggingface-hub 2, which fastembed and litellm (below) don't take
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu "docling==${DOCLING_VERSION}" "transformers>=4.56,<5"
RUN docling-tools models download layout tableformer rapidocr -o /opt/docling-models \
    && rm -rf /opt/docling-models/docling-project--docling-layout-heron-onnx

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
# the version it reports: the release, or on staging the release and the commit (<version>-staging.<commit>, as
# fleet-host's); empty for a local build without --build-arg, which reports the package's version
ARG FLEET_RUNTIME_VERSION=
ENV FLEET_RUNTIME_VERSION=$FLEET_RUNTIME_VERSION
VOLUME /fleet
CMD ["agent-runtime"]
