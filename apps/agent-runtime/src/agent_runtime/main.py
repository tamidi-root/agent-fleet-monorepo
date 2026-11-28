"""Agent loop entry point (design notes §6, §16).

Runs inside the agent's laptop. On start: read the handoff note and memory, then wait on the inbox
(through the control plane), work, checkpoint. Harness and memory wiring come later.
"""

import os


def main() -> None:
    agent_id = os.environ.get("AGENT_ID", "<unset>")
    print(f"agent-runtime: not implemented yet (agent {agent_id})")


if __name__ == "__main__":
    main()
