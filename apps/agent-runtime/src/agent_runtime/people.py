"""The people map: who the agent meets on its channels. When a message comes from, or mentions, an account the agent
doesn't know yet, that one account is looked up (its name, the email the channel shows, its other ids) and kept as a
channel identity joined to a person (identity.map_account), unverified until the owner or the chain above confirms
them. It is how the agent knows who is who; it never makes anyone trusted."""

from __future__ import annotations

from . import identity, lark, slack
from .memory import Memory


def _unknown(memory: Memory, channel: str, accounts: list[str], me: str) -> list[str]:
    """Accounts not on the map yet: never met, or bound (e.g. by the email the channel shows) but never looked up."""
    out = []
    for account in dict.fromkeys(str(a) for a in accounts if a):
        known = identity.binding(memory, channel, account)
        if account != me and (not known or not known.attrs.get("seen_in")):
            out.append(account)
    return out


def know_slack(memory: Memory, token: str, accounts: list[str], where: str, me: str = "") -> int:
    """Slack accounts met in a message (its sender, the people it mentions) that aren't known yet; bots left out."""
    added = 0
    for account in _unknown(memory, "slack", accounts, me):
        try:
            user = slack.call("users.info", token, {"user": account}).get("user") or {}
        except slack.SlackError:
            continue
        if user.get("is_bot") or user.get("deleted"):
            continue
        profile = user.get("profile") or {}
        name = str(profile.get("real_name") or user.get("real_name") or user.get("name") or "")
        added += identity.map_account(memory, "slack", account, name, str(profile.get("email") or ""), where)
    return added


def know_lark(memory: Memory, domain: str, token: str, accounts: list[str], where: str, me: str = "") -> int:
    """Lark accounts (open_id) met in a message that aren't known yet: their name, email, user_id and union_id when Lark
    shows them (a contact scope)."""
    added = 0
    for account in _unknown(memory, "lark", accounts, me):
        shown = lark.person(domain, token, account)
        added += identity.map_account(memory, "lark", account, shown.pop("name", ""), shown.pop("email", ""), where, extra=shown)
    return added
