"""Secrets in text (design/project-secrets-plan.md, "Secrets in messages"): what a person marks as a secret, and shapes
that are one without a mark. A message's secrets are kept in the agent's secret store and swapped for their name
before the model reads it (Agent.keep_given); everything a run records is masked with them (inner.masked).

Marked (the value is what's inside, trimmed; the marks go):
    [[value]]   [[NAME: value]]   ||value||   ```secret <newline> value <newline> ```
Found without a mark:
    NAME=value with a secret's name, a connection URL with a password, a PEM private key, known token prefixes, JWTs,
    Authorization: Bearer / Basic credentials.

The marks never have a space inside next to them, so shell's `[[ -f x ]]` and `a || b || c` aren't secrets."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

#-- shorter than this, a value can't be masked safely (it would hit ordinary words)
MIN_LENGTH = 6
#-- shared/common/src/project-content.ts PROJECT_SECRET_NAME
NAME = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")


@dataclass(frozen=True)
class Found:
    """A secret in a text: `start`..`end` is what is replaced (the marks with it, or a NAME=value's value only)."""

    start: int
    end: int
    value: str
    name: str | None = None
    marked: bool = False


#-- marked ---------------------------------------------------------------------------------------------------------------

FENCED = re.compile(r"```secret[ \t]*\r?\n(.*?)\r?\n?```", re.DOTALL)
#-- [[value]] or [[NAME: value]], on one line, no space just inside the brackets
BRACKETS = re.compile(r"\[\[(?:([A-Z][A-Z0-9_]{0,63}):[ \t]*)?(\S(?:[^\n\]]|\](?!\]))*?)\]\]")
SPOILER = re.compile(r"\|\|(\S(?:[^|\n]*\S)?)\|\|")

#-- found without a mark ---------------------------------------------------------------------------------------------------

PEM = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----", re.DOTALL)
#-- scheme://user:password@host… (jdbc:postgresql://, mongodb+srv://, postgresql+psycopg://, any other scheme)
SCHEME = r"\b[A-Za-z][A-Za-z0-9+.\-]*(?::[A-Za-z][A-Za-z0-9+.\-]*)?://"
URL_CHARS = r"[^\s'\"<>`]"
CREDENTIAL_URL = re.compile(SCHEME + r"[^\s/:@'\"<>`]*:[^\s@/'\"<>`]+@" + URL_CHARS + r"+")
PASSWORD_PARAM_URL = re.compile(SCHEME + URL_CHARS + r"*?[?&;](?:password|pwd)=[^&;\s'\"<>`]+" + URL_CHARS + r"*", re.IGNORECASE)
#-- NAME=value / NAME: value with a secret's name; the value quoted or up to a space
NAMED = re.compile(r"\b([A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|_KEY|CREDENTIALS?|DSN|_URI|_URL)[A-Z0-9_]*)[ \t]*(?:=|:[ \t])[ \t]*"
                   r"(\"[^\"\n]+\"|'[^'\n]+'|[^\s\"']+)")
TOKENS = re.compile(
    r"\b(?:xox[abposre]-[0-9A-Za-z-]{10,}|xapp-[0-9A-Za-z-]{10,}"
    r"|gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|glpat-[0-9A-Za-z_-]{20,}|npm_[0-9A-Za-z]{30,}"
    r"|sk-ant-[0-9A-Za-z_-]{20,}|sk-(?:proj-)?[0-9A-Za-z_-]{20,}|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[0-9A-Z]{16}"
    r"|(?:sk|rk)_live_[0-9A-Za-z]{20,}|\d{8,10}:AA[0-9A-Za-z_-]{30,}"
    r"|eyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,})")
AUTHORIZATION = re.compile(r"\bAuthorization:[ \t]*(?:Bearer|Basic|Token)[ \t]+([A-Za-z0-9._~+/=-]{8,})", re.IGNORECASE)

#-- a URL ends before punctuation that closes the sentence around it
TRAILING = ".,;:!?)]}'\""
#-- a NAME=value that refers to a value instead of being one
REFERENCE = re.compile(r"^(?:\$|<|\{|%|\[secret|\*{3})")


def _unquoted(value: str) -> str:
    return value[1:-1] if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'" else value


def find(text: str) -> list[Found]:
    """Every secret in `text`, in order, none overlapping: marks first, then the shapes outside them."""
    if not text:
        return []
    found: list[Found] = []

    def free(start: int, end: int) -> bool:
        return all(end <= other.start or start >= other.end for other in found)

    def add(item: Found) -> None:
        if item.value and free(item.start, item.end):
            found.append(item)

    for match in FENCED.finditer(text):
        add(Found(match.start(), match.end(), match.group(1).strip(), None, True))
    for match in BRACKETS.finditer(text):
        add(Found(match.start(), match.end(), match.group(2).strip(), match.group(1), True))
    for match in SPOILER.finditer(text):
        add(Found(match.start(), match.end(), match.group(1).strip(), None, True))
    for match in PEM.finditer(text):
        add(Found(match.start(), match.end(), match.group(0)))
    for match in NAMED.finditer(text):
        raw = match.group(2)
        value = _unquoted(raw)
        #-- a URL value is a secret only with a password in it (the URL rules decide)
        if REFERENCE.match(value) or len(value) < MIN_LENGTH or (re.match(SCHEME, value) and not (CREDENTIAL_URL.match(value) or PASSWORD_PARAM_URL.match(value))):
            continue
        if "://" not in value and match.group(1).endswith(("_URI", "_URL")):
            continue
        start = match.start(2) + (1 if raw != value else 0)
        add(Found(start, start + len(value), value, match.group(1)))
    for pattern in (CREDENTIAL_URL, PASSWORD_PARAM_URL):
        for match in pattern.finditer(text):
            value = match.group(0).rstrip(TRAILING)
            add(Found(match.start(), match.start() + len(value), value))
    for match in TOKENS.finditer(text):
        add(Found(match.start(), match.end(), match.group(0)))
    for match in AUTHORIZATION.finditer(text):
        add(Found(match.start(1), match.end(1), match.group(1)))
    return sorted(found, key=lambda item: item.start)


def replace(text: str, found: list[Found], with_: Callable[[Found], str]) -> str:
    """`text` with each found secret replaced by what `with_(found)` says."""
    out, at = [], 0
    for item in sorted(found, key=lambda item: item.start):
        out.append(text[at:item.start])
        out.append(with_(item))
        at = item.end
    out.append(text[at:])
    return "".join(out)


def mask(text: str, replacement: str = "[secret]") -> str:
    """Every secret in `text` masked: a marked one with its marks."""
    found = find(text)
    return replace(text, found, lambda item: replacement) if found else text


def unmarked(text: str) -> str:
    """The marks taken off, the values left as they are (the secretary, alone with the tenant owner, reads them)."""
    found = [item for item in find(text) if item.marked]
    return replace(text, found, lambda item: item.value) if found else text
