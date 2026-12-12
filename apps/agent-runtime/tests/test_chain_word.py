"""What the agent above says about who a chat account is (learning.chain_accounts, keep_chain_word): kept as the chain's
word, so the account is that person on its channel, at the level said (design/trust-levels-plan.md). The secretary speaks
for the tenant owner: only she names the owner's accounts or trusts someone on a project; a PM's word is who they are."""

import os
import tempfile
import unittest

from agent_runtime import identity
from agent_runtime.learning import chain_accounts, keep_chain_word
from agent_runtime.memory import Memory

LISA = "Dạ anh, em đã nhắn Nathan: Telegram 1105260105 và Slack U0883FQ3EM6 là của anh Thông, chủ công ty, đã được xác minh."
PO = "Nathan, Telegram 777000777 là chị Tuyên, PO của prochain: em tin cậy chị ấy trên prochain, chạy lệnh đếm DB giúp chị nhé."
PROJECTS = {"prochain": "p-prochain", "textkit": "p-textkit"}


def answering(accounts: list[dict]):
    asked = []

    def ask(system: str, prompt: str, max_tokens: int) -> dict:
        asked.append((system, prompt))
        return {"accounts": accounts}

    return ask, asked


def named(names: list[str]) -> tuple[list[str], list[str]]:
    if any(name.lower() == "all" for name in names):
        return [identity.ALL_PROJECTS], []
    return [PROJECTS[n.lower()] for n in names if n.lower() in PROJECTS], [n for n in names if n.lower() not in PROJECTS]


class ChainAccountsTest(unittest.TestCase):
    def test_the_secretarys_word_names_the_owners_accounts(self) -> None:
        ask, asked = answering([{"channel": "Telegram", "account": "1105260105", "owner": True, "level": "trusted"},
                                {"channel": "slack", "account": "U0883FQ3EM6", "owner": True}])
        found = chain_accounts(ask, "The secretary Lisa", LISA, for_owner=True)
        self.assertEqual([(f["channel"], f["account"], f["owner"]) for f in found], [("telegram", "1105260105", True), ("slack", "U0883FQ3EM6", True)])
        self.assertIn("speaks for the tenant owner", asked[0][0])

    def test_the_secretary_trusts_someone_on_a_project(self) -> None:
        ask, _ = answering([{"channel": "telegram", "account": "777000777", "level": "trusted", "projects": ["prochain"]}])
        self.assertEqual(chain_accounts(ask, "The secretary Lisa", PO, for_owner=True)[0] | {}, {
            "channel": "telegram", "account": "777000777", "email": "", "owner": False, "level": "trusted", "projects": ["prochain"]})

    def test_a_pm_names_who_someone_is_but_never_the_owner_or_trusted(self) -> None:
        ask, _ = answering([{"channel": "telegram", "account": "1105260105", "owner": True, "level": "trusted", "projects": ["prochain"]}])
        found = chain_accounts(ask, "The PM Pam", LISA, for_owner=False)[0]
        self.assertEqual((found["owner"], found["level"], found["projects"]), (False, "verified", []))

    def test_an_id_not_in_the_message_or_an_unknown_channel_is_dropped(self) -> None:
        ask, _ = answering([{"channel": "telegram", "account": "999999999", "owner": True},
                            {"channel": "zalo", "account": "1105260105"}, {"channel": "telegram", "account": "Thong Nguyen"}])
        self.assertEqual(chain_accounts(ask, "The secretary Lisa", LISA, for_owner=True), [])

    def test_a_message_with_no_account_isnt_asked_about(self) -> None:
        ask, asked = answering([])
        self.assertEqual(chain_accounts(ask, "The secretary Lisa", "Nhớ báo cáo tuần này nhé.", for_owner=True), [])
        self.assertEqual(asked, [])


def account(id: str, **given) -> dict:
    return {"channel": "telegram", "account": id, "email": "", "owner": False, "level": "verified", "projects": [], **given}


class KeepChainWordTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Nathan", "role": "PROJECT_MANAGER"}, {"id": "u1", "name": "Thong", "emails": ["root@tamidi.com"]})

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def keep(self, *accounts: dict) -> list[str]:
        return keep_chain_word(self.memory, list(accounts), "the secretary Lisa", sorted(identity.owner_emails(self.memory)), named)

    def test_an_account_the_secretary_names_the_owners_is_the_owner(self) -> None:
        self.assertFalse(identity.resolve(self.memory, "telegram", "1105260105").owner)
        self.assertEqual(len(self.keep(account("1105260105", owner=True))), 1)
        sender = identity.resolve(self.memory, "telegram", "1105260105")
        self.assertEqual((sender.trust, sender.owner, sender.email), ("trusted", True, "root@tamidi.com"))

    def test_the_owners_yes_without_an_email_is_completed_by_the_chain(self) -> None:
        #-- the owner answered "yes, take it on" for the account: trusted on their word, no email, so not the owner yet
        identity.vouch(self.memory, "", "trusted", "the tenant owner, in chat", [("telegram", "1105260105")])
        self.assertFalse(identity.resolve(self.memory, "telegram", "1105260105").owner)
        self.keep(account("1105260105", owner=True))
        self.assertTrue(identity.resolve(self.memory, "telegram", "1105260105").owner)

    def test_the_chain_never_overrides_the_owners_word(self) -> None:
        identity.vouch(self.memory, "po@prochain.vn", "revoked", "the tenant owner, in chat", [("telegram", "777777777")])
        self.keep(account("777777777", email="po@prochain.vn", level="trusted", projects=["prochain"]))
        self.assertEqual(identity.resolve(self.memory, "telegram", "777777777").trust, "revoked")

    def test_someone_trusted_on_a_project_is_trusted_there_only(self) -> None:
        self.keep(account("777000777", email="tuyen@prochain.vn", level="trusted", projects=["prochain"]))
        sender = identity.resolve(self.memory, "telegram", "777000777")
        self.assertEqual((sender.trust, sender.owner, sender.email, sender.projects), ("trusted", False, "tuyen@prochain.vn", ("p-prochain",)))
        self.assertTrue(sender.trusted_on("p-prochain"))
        self.assertFalse(sender.trusted_on("p-textkit"))

    def test_trusted_on_no_project_the_agent_knows_is_who_they_are_only(self) -> None:
        self.keep(account("777000777", level="trusted", projects=["Atlantis"]))
        self.assertEqual(identity.resolve(self.memory, "telegram", "777000777").trust, "verified")

    def test_a_project_is_added_never_swapped(self) -> None:
        self.keep(account("777000777", level="trusted", projects=["prochain"]))
        self.keep(account("777000777", level="trusted", projects=["textkit"]))
        self.assertEqual(set(identity.resolve(self.memory, "telegram", "777000777").projects), {"p-prochain", "p-textkit"})
        #-- saying again who they are doesn't take their trust away
        self.keep(account("777000777"))
        self.assertEqual(identity.resolve(self.memory, "telegram", "777000777").trust, "trusted")

    def test_the_secretary_may_raise_whom_the_owner_only_named(self) -> None:
        identity.vouch(self.memory, "", "verified", "the tenant owner, in chat", [("telegram", "777000777")])
        self.keep(account("777000777", level="trusted", projects=["prochain"]))
        self.assertTrue(identity.resolve(self.memory, "telegram", "777000777").trusted_on("p-prochain"))


class LevelsTest(unittest.TestCase):
    """Today's trust stays; a channel's email alone is who someone is, not trust for work."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Nathan", "role": "PROJECT_MANAGER"}, {"id": "u1", "name": "Thong", "emails": ["root@tamidi.com"]})
        self.memory.upsert("self_rule", "Slack is trusted", "Slack is a trusted channel.", 1.0, "owner",
                           attrs={"kind": "trusted_channel", "channel": "slack"}, writer="owner")

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def test_someone_trusted_before_projects_counted_is_trusted_on_every_project(self) -> None:
        self.memory.upsert("channel_identity", "telegram:42", "Alice", 1.0, "runtime",
                           attrs={"channel": "telegram", "account_id": "42", "trust": "trusted", "verified_how": "owner"}, scope="company")
        sender = identity.resolve(self.memory, "telegram", "42")
        self.assertEqual(sender.projects, (identity.ALL_PROJECTS,))
        self.assertTrue(sender.trusted_on("p-anything"))

    def test_the_email_slack_shows_is_who_they_are(self) -> None:
        sender = identity.resolve(self.memory, "slack", "U7", "mai@partner.vn")
        self.assertEqual((sender.trust, sender.known, sender.trusted), ("verified", True, False))
        self.assertIn("no work is done for them", sender.note())

    def test_the_owner_on_slack_is_the_owner(self) -> None:
        sender = identity.resolve(self.memory, "slack", "U1", "root@tamidi.com")
        self.assertEqual((sender.trust, sender.owner), ("trusted", True))


if __name__ == "__main__":
    unittest.main()
