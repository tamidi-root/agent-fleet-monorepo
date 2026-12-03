"""The agent's own unprivileged user (`agent`, made in the image). The runtime runs as root and is the only one that
reaches the key socket (fleet-host makes it 0600): what the model runs (its terminal, the MCP servers it starts) runs as
this user, so a command can't take the runtime's session or keys and step around what the runtime enforces. The
terminal becomes this user in /etc/bash.bashrc (Dockerfile); the file editor, which runs in the runtime itself, is kept
to the folders that are the agent's (`allowed`). Outside the image (tests, a developer's machine) there is no such user
and nothing changes."""

from __future__ import annotations

import os
import pwd

USER = "agent"
#-- the folders the runtime hands the agent's user once, when it first runs with it (earlier runtimes wrote them as root)
HANDED_OVER = ("work", "chat", "secrets", "home")
MARK = ".agent-user"


def account() -> pwd.struct_passwd | None:
    """The agent's user, when the runtime is root and the image has it."""
    if os.geteuid() != 0:
        return None
    try:
        return pwd.getpwnam(USER)
    except KeyError:
        return None


def give(*paths: str) -> None:
    """Make files and folders the runtime wrote the agent's, so its terminal can change them."""
    user = account()
    if not user:
        return
    for path in paths:
        try:
            os.lchown(path, user.pw_uid, user.pw_gid)
        except OSError:
            pass


def give_tree(root: str) -> None:
    if not account() or not os.path.isdir(root):
        return
    give(root)
    for folder, folders, files in os.walk(root):
        give(*(os.path.join(folder, name) for name in folders + files))


def run_as(command: list[str]) -> list[str]:
    """A command (an MCP server the agent set up) run as the agent's user, with its home (where such servers keep their
    sign-ins) and its environment."""
    return ["runuser", "-u", USER, "--", *command] if account() else command


def setup(state_dir: str) -> None:
    """The agent's home, and the folders it works in handed over once."""
    home = os.path.join(state_dir, "home")
    os.makedirs(home, mode=0o700, exist_ok=True)
    if not account():
        return
    give(home)
    mark = os.path.join(state_dir, MARK)
    if os.path.exists(mark):
        return
    for name in HANDED_OVER:
        give_tree(os.path.join(state_dir, name))
    with open(mark, "w", encoding="utf-8") as handle:
        handle.write("1")


def allowed(path: str, roots: list[str]) -> bool:
    """Whether a path (links followed) is inside one of the agent's folders."""
    real = os.path.realpath(path)
    for root in roots:
        base = os.path.realpath(root)
        if real == base or real.startswith(base.rstrip(os.sep) + os.sep):
            return True
    return False


def roots(workdir: str, state_dir: str) -> list[str]:
    """Where the file editor may read and write: the run's workspace, the agent's home, its secret store, /tmp."""
    return [workdir, os.path.join(state_dir, "home"), os.path.join(state_dir, "secrets"), "/tmp"]
