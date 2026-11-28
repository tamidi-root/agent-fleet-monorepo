# Base laptop image (design notes §6): generic tools only, no project toolchains.
# Agents set up project toolchains themselves and save the script to memory.
FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home agent
WORKDIR /opt/agent-runtime
COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .

USER agent
WORKDIR /home/agent
CMD ["agent-runtime"]
