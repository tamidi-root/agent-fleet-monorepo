"""The git guard in the agent's terminal (docs/agent-git-access-plan.md §4 Runtime): rules kept in code, not only in the
prompt. Every command the agent runs in its terminal is read here first; a refused one never runs.

- No force push except `--force-with-lease`: `git push --force`, `-f` or a `+refspec` without it is refused.
- No branch deletion on the remote: `git push --delete` / `-d`, a `:branch` refspec, `--mirror`, `--prune`, and
  `git branch -d/-D` of a remote ref.
- An agent's git key (an engineer's, a PM's) reaches every repository of the tenant owner's account: its clone, fetch,
  pull, push and ls-remote of a GitHub or Azure DevOps repository its projects didn't pick is refused
  (docs/connector-sign-in-plan.md §5). When none of its projects uses a code host, only the rules above apply.

The reading is conservative: commands chained with `&&`, `||`, `;`, `|` or `&`, an environment prefix (`A=1 git ...`,
`env`, `sudo`), `git -C <dir>`, `cd <dir> && git ...`, `bash -c "..."`, `$(...)` and backticks are all read. Aliases and
scripts the agent writes are not: the host's rules on `main` are the last line.
"""

from __future__ import annotations

import os
import re
import shlex
import subprocess
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass

GITHUB, AZURE = "github", "azure"
GITHUB_HOSTS = {"github.com", "www.github.com", "ssh.github.com"}
AZURE_HOSTS = {"dev.azure.com", "ssh.dev.azure.com", "vs-ssh.visualstudio.com"}

REFUSED = "Refused by your git guard"
FORCE = (f"{REFUSED}: a force push overwrites other people's work. Push without force, or with --force-with-lease when you rebased "
         "(never --force, -f or a +refspec without it).")
DELETE = (f"{REFUSED}: agents never delete a branch on the remote (git push --delete / -d / :branch, --mirror, --prune, "
          "git branch -d -r). Leave the branch; merged branches are removed by the host.")


@dataclass(frozen=True)
class Repo:
    """A repository on a code host: GitHub (owner, name) or Azure DevOps (organization as owner, project, name). An empty
    part is unknown: it matches any."""

    host: str
    name: str
    owner: str = ""
    project: str = ""

    def covers(self, other: Repo) -> bool:
        def same(mine: str, theirs: str) -> bool:
            return not mine or not theirs or mine == theirs

        return self.host == other.host and bool(self.name) and self.name == other.name and same(self.owner, other.owner) and same(self.project, other.project)

    def __str__(self) -> str:
        return "/".join(part for part in (self.owner, self.project, self.name) if part)


def host_kind(host: str) -> str:
    host = host.lower()
    if host in GITHUB_HOSTS:
        return GITHUB
    if host in AZURE_HOSTS or host.endswith(".visualstudio.com"):
        return AZURE
    return ""


def _clean(part: str) -> str:
    part = urllib.parse.unquote(part).strip().lower()
    return part[:-4] if part.endswith(".git") else part


def _split_url(url: str) -> tuple[str, str, str] | None:
    """(host, user, path) of a git URL: `scheme://[user@]host[:port]/path` or scp-like `[user@]host:path`. None for a local
    path or anything else."""
    url = url.strip()
    if "://" in url:
        parts = urllib.parse.urlsplit(url)
        if parts.scheme == "file" or not parts.hostname:
            return None
        return parts.hostname, parts.username or "", parts.path
    found = re.fullmatch(r"(?:([^@/\s]+)@)?([A-Za-z0-9.-]+):(?!//)(.+)", url)
    if not found or "/" in (found.group(2) or "") or url.startswith(("/", ".", "~")):
        return None
    return found.group(2), found.group(1) or "", found.group(3)


def looks_like_url(text: str) -> bool:
    return _split_url(text) is not None or text.startswith(("/", "./", "../", "~", "file:"))


def parse_remote(url: str) -> Repo | None:
    """The repository a git URL names, when it is on GitHub or Azure DevOps; None for any other host or a local path. A
    URL on those hosts that names no repository gives a Repo with no name (it matches nothing)."""
    split = _split_url(url)
    if not split:
        return None
    host, _user, path = split
    kind = host_kind(host)
    if not kind:
        return None
    parts = [_clean(part) for part in path.strip("/").split("/") if part.strip()]
    if kind == GITHUB:
        return Repo(GITHUB, parts[1], parts[0]) if len(parts) >= 2 else Repo(GITHUB, "")
    host = host.lower()
    if parts and parts[0] == "v3":
        #-- ssh: v3/{organization}/{project}/{repository}
        return Repo(AZURE, parts[3], parts[1], parts[2]) if len(parts) >= 4 else Repo(AZURE, "")
    if "_git" in parts:
        at = parts.index("_git")
        name = parts[at + 1] if len(parts) > at + 1 else ""
        before = [part for part in parts[:at] if part != "defaultcollection"]
        if host == "dev.azure.com":
            org = before[0] if before else ""
            project = before[1] if len(before) > 1 else name
        else:
            #-- {organization}.visualstudio.com/[DefaultCollection/]{project}/_git/{repository}
            org = host.split(".")[0]
            project = before[0] if before else name
        return Repo(AZURE, name, org, project)
    return Repo(AZURE, "")


def organization_of(value: str) -> str:
    """An organization as a connector or project names it: a name, or its URL (https://dev.azure.com/acme,
    https://acme.visualstudio.com, https://github.com/acme)."""
    value = value.strip()
    if not value:
        return ""
    if "://" in value:
        parts = urllib.parse.urlsplit(value)
        host = (parts.hostname or "").lower()
        path = [part for part in parts.path.split("/") if part]
        if host.endswith(".visualstudio.com") and host not in AZURE_HOSTS:
            return host.split(".")[0]
        return _clean(path[0]) if path else ""
    return _clean(value.strip("/").split("/")[0])


def configured_repo(kind: str, repository: str, organization: str = "", project: str = "") -> Repo | None:
    """A repository a project names (its connector settings): a URL, or `repo`, `owner/repo` (GitHub), `project/repo` or
    `org/project/repo` (Azure DevOps), with the connector's organization filling what it leaves out."""
    repository = repository.strip()
    if not repository:
        return None
    if _split_url(repository):
        return parse_remote(repository)
    parts = [_clean(part) for part in repository.strip("/").split("/") if part.strip()]
    org = organization_of(organization)
    if kind == GITHUB:
        return Repo(GITHUB, parts[-1], parts[-2] if len(parts) >= 2 else org)
    if kind == AZURE:
        if len(parts) >= 3:
            return Repo(AZURE, parts[-1], parts[-3], parts[-2])
        return Repo(AZURE, parts[-1], org, parts[0] if len(parts) == 2 else _clean(project))
    return None


# -- reading a command line ---------------------------------------------------------------------------------------------

SEPARATORS = {";", "&&", "||", "|", "|&", "&", "(", ")", ";;"}
#-- words before the command that don't change which command it is
WRAPPERS = {"sudo", "env", "command", "exec", "nohup", "time", "nice", "builtin", "!", "{", "then", "do", "else", "if", "while", "until"}
#-- wrappers' options that take a value
WRAPPER_VALUES = {"sudo": {"-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U"}, "env": {"-u", "-C", "-S"}, "nice": {"-n"}}
SHELLS = {"bash", "sh", "zsh", "dash"}


def _words(command: str) -> list[str]:
    text = command.replace("\\\n", " ").replace("\n", " ; ")
    try:
        lexer = shlex.shlex(text, posix=True, punctuation_chars=";&|()<>")
        lexer.whitespace_split = True
        return list(lexer)
    except ValueError:
        #-- unbalanced quotes: read word by word, which can only find more
        return text.replace(";", " ; ").replace("&&", " && ").replace("|", " | ").split()


def segments(command: str) -> list[list[str]]:
    """The simple commands in a command line, as word lists, redirections left out."""
    out: list[list[str]] = []
    current: list[str] = []
    words = _words(command)
    index = 0
    while index < len(words):
        word = words[index]
        if word in SEPARATORS:
            if current:
                out.append(current)
            current = []
        elif word and set(word) <= set("<>&|") and ("<" in word or ">" in word):
            #-- a redirection: its target goes too, and a file descriptor number just before it
            if current and current[-1].isdigit():
                current.pop()
            index += 1
        else:
            current.append(word)
        index += 1
    if current:
        out.append(current)
    return out


def substitutions(command: str) -> list[str]:
    """What runs inside `$(...)` and backticks, which run even inside double quotes."""
    found = re.findall(r"`([^`]*)`", command)
    start = command.find("$(")
    while start != -1:
        depth, end = 0, start + 1
        while end < len(command):
            if command[end] == "(":
                depth += 1
            elif command[end] == ")":
                depth -= 1
                if depth == 0:
                    break
            end += 1
        found.append(command[start + 2:end])
        start = command.find("$(", start + 2)
    return found


def _program(words: list[str]) -> list[str]:
    """The command itself: environment assignments and wrappers (env, sudo, nohup...) skipped."""
    index = 0
    while index < len(words):
        word = words[index]
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", word):
            index += 1
            continue
        base = os.path.basename(word)
        if base in WRAPPERS:
            index += 1
            takes = WRAPPER_VALUES.get(base, set())
            while index < len(words) and words[index].startswith("-") and words[index] != "--":
                index += 2 if words[index] in takes else 1
            if index < len(words) and words[index] == "--":
                index += 1
            continue
        if base == "timeout":
            index += 1
            while index < len(words) and words[index].startswith("-"):
                index += 2 if words[index] in ("-s", "-k", "--signal", "--kill-after") else 1
            index += 1  # the duration
            continue
        return words[index:]
    return []


# -- git's own arguments -----------------------------------------------------------------------------------------------

GIT_VALUES = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--exec-path"}
#-- each subcommand's options that take the next word as their value
VALUES = {
    "push": {"--repo", "--push-option", "-o", "--receive-pack", "--exec"},
    "clone": {"-b", "--branch", "-o", "--origin", "-c", "--config", "--depth", "--reference", "--reference-if-able", "--separate-git-dir", "-u",
              "--upload-pack", "-j", "--jobs", "--template", "--shallow-since", "--shallow-exclude", "--filter", "--server-option", "--bundle-uri", "--revision"},
    "fetch": {"--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "--upload-pack", "-o", "--server-option", "--negotiation-tip",
              "--refmap", "--recurse-submodules-default", "--filter"},
    "pull": {"--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "--upload-pack", "-o", "--server-option", "--negotiation-tip",
             "--refmap", "-s", "--strategy", "-X", "--strategy-option", "--recurse-submodules-default", "--filter"},
    "ls-remote": {"--upload-pack", "-o", "--server-option", "--sort"},
}
#-- short options whose value may follow in the same word (`-oci.skip`)
SHORT_VALUES = {"o", "j", "b", "c", "u", "s", "X"}
NETWORK = {"clone", "fetch", "pull", "push", "ls-remote"}


def moved(cwd: str | None, target: str) -> str | None:
    """The directory after `cd target` (or `git -C target`) from `cwd`; None when it can't be known."""
    if not target or target.startswith(("-", "~", "$")):
        return None
    if os.path.isabs(target):
        return target
    return os.path.join(cwd, target) if cwd else None


@dataclass
class GitCall:
    cwd: str | None
    sub: str
    args: list[str]


def git_call(words: list[str], cwd: str | None) -> GitCall | None:
    """A `git ...` simple command: the directory it works in (`-C`), its subcommand and the subcommand's arguments."""
    program = _program(words)
    if not program or os.path.basename(program[0]) != "git":
        return None
    index = 1
    while index < len(program) and program[index].startswith("-"):
        option, _, value = program[index].partition("=")
        if option in GIT_VALUES and not value:
            value = program[index + 1] if index + 1 < len(program) else ""
            index += 1
        if option == "-C" and value:
            cwd = moved(cwd, value)
        index += 1
    if index >= len(program):
        return None
    return GitCall(cwd, program[index], program[index + 1:])


@dataclass
class Parsed:
    flags: set[str]
    positionals: list[str]
    values: dict[str, str]


def parse_args(sub: str, args: list[str]) -> Parsed:
    """Options (long as written, short split into single letters), their values, and the rest."""
    takes = VALUES.get(sub, set())
    flags: set[str] = set()
    values: dict[str, str] = {}
    positionals: list[str] = []
    index = 0
    while index < len(args):
        word = args[index]
        if word == "--":
            positionals += args[index + 1:]
            break
        if word.startswith("--"):
            option, equals, value = word.partition("=")
            if not equals and option in takes:
                value = args[index + 1] if index + 1 < len(args) else ""
                index += 1
            flags.add(option)
            if equals or option in takes:
                values[option] = value
        elif word.startswith("-") and len(word) > 1:
            for at, letter in enumerate(word[1:], start=1):
                flags.add(f"-{letter}")
                if letter in SHORT_VALUES and f"-{letter}" in takes:
                    rest = word[at + 1:]
                    if not rest:
                        rest = args[index + 1] if index + 1 < len(args) else ""
                        index += 1
                    values[f"-{letter}"] = rest
                    break
        else:
            positionals.append(word)
        index += 1
    return Parsed(flags, positionals, values)


def push_refusal(parsed: Parsed) -> str | None:
    flags = parsed.flags
    refspecs = parsed.positionals[1:]
    if flags & {"--delete", "-d", "--mirror", "--prune"} or any(spec.lstrip("+").startswith(":") for spec in refspecs):
        return DELETE
    lease = "--force-with-lease" in flags and "--no-force-with-lease" not in flags
    forced = bool(flags & {"--force", "-f"}) or any(spec.startswith("+") for spec in refspecs)
    if forced and not lease:
        return FORCE
    return None


def branch_refusal(parsed: Parsed) -> str | None:
    if parsed.flags & {"-d", "-D", "--delete"} and parsed.flags & {"-r", "--remotes"}:
        return DELETE
    return None


def remotes_of(sub: str, parsed: Parsed) -> list[str | None]:
    """The remotes (names or URLs) a network command talks to; None is the default one."""
    if sub == "clone":
        return parsed.positionals[:1]
    if sub in ("fetch", "pull") and "--all" in parsed.flags:
        return ["*"]
    if sub == "fetch" and "--multiple" in parsed.flags:
        return list(parsed.positionals) or [None]
    if sub == "push" and not parsed.positionals and parsed.values.get("--repo"):
        return [parsed.values["--repo"]]
    return parsed.positionals[:1] or [None]


# -- the remotes a repository has (read from its own config) -------------------------------------------------------------


def _git(cwd: str, *args: str) -> str:
    try:
        done = subprocess.run(["git", "-c", "safe.directory=*", "-C", cwd, *args], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def remote_urls(cwd: str | None, name: str | None, push: bool = False) -> list[str]:
    """The URLs of a remote of the repository in `cwd`: by name, every remote (`*`), or the default one (the current
    branch's remote, else origin). [] when not known."""
    if not cwd or not os.path.isdir(cwd):
        return []
    if name == "*":
        names = _git(cwd, "remote").split()
    elif name is None:
        branch = _git(cwd, "symbolic-ref", "--short", "-q", "HEAD")
        names = [(_git(cwd, "config", "--get", f"branch.{branch}.remote") if branch else "") or "origin"]
    else:
        names = [name]
    urls = []
    for remote in names:
        url = _git(cwd, "remote", "get-url", *(["--push"] if push else []), remote)
        urls += [url] if url else []
    return urls


# -- the guard ------------------------------------------------------------------------------------------------------------


@dataclass
class Guard:
    """`repos`: the repositories the agent's projects picked, when its remotes are kept to them (an engineer, a PM);
    None: no such rule. An empty list: nothing picked, so every GitHub and Azure DevOps repository is refused."""

    repos: list[Repo] | None = None
    urls_of: Callable[[str | None, str | None, bool], list[str]] = remote_urls

    def check(self, command: str, cwd: str | None = None, depth: int = 0) -> str | None:
        """Why the command is refused, or None to run it."""
        if depth > 3 or "git" not in command:
            return None
        for inner in substitutions(command):
            if refused := self.check(inner, cwd, depth + 1):
                return refused
        for words in segments(command):
            program = _program(words)
            if not program:
                continue
            base = os.path.basename(program[0])
            if base in ("cd", "pushd"):
                cwd = moved(cwd, program[1] if len(program) > 1 else "")
                continue
            if base in SHELLS or base == "eval":
                script = (next((program[at + 1] for at, word in enumerate(program[:-1]) if re.fullmatch(r"-[A-Za-z]*c[A-Za-z]*", word)), None)
                          if base in SHELLS else " ".join(program[1:]))
                if script and (refused := self.check(script, cwd, depth + 1)):
                    return refused
                continue
            call = git_call(words, cwd)
            if call and (refused := self.check_git(call)):
                return refused
        return None

    def check_git(self, call: GitCall) -> str | None:
        parsed = parse_args(call.sub, call.args)
        if call.sub == "push" and (refused := push_refusal(parsed)):
            return refused
        if call.sub == "branch" and (refused := branch_refusal(parsed)):
            return refused
        if call.sub in NETWORK and self.repos is not None:
            for remote in remotes_of(call.sub, parsed):
                urls = [remote] if remote and remote != "*" and looks_like_url(remote) else self.urls_of(call.cwd, remote, call.sub == "push")
                for url in urls:
                    if refused := self.check_url(url):
                        return refused
        return None

    def check_url(self, url: str) -> str | None:
        repo = parse_remote(url)
        if repo is None or any(allowed.covers(repo) for allowed in self.repos or []):
            return None
        named = ", ".join(sorted({str(allowed) for allowed in self.repos or []})) or "none picked yet"
        return (f"{REFUSED}: {str(repo) or url} isn't a repository of your projects ({named}). Clone, fetch and push only the repositories "
                "picked for your projects; if this one is needed, say so (the tenant owner adds it to the project's pick).")
