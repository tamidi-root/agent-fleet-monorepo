"""What the agent above says about who a chat account is (learning.chain_accounts, keep_chain_word): kept as the chain's
word, so the account is that person on its channel; the secretary speaks for the tenant owner."""

import os
import tempfile
import unittest

from agent_runtime import identity
from agent_runtime.learning import chain_accounts, keep_chain_word
from agent_runtime.memory import Memory

LISA = ("Dạ anh, em đã nhắn Nathan: Telegram 1105260105 và Slack U0883FQ3EM6 là của anh Thông, chủ công ty, đã được xác minh.")


def answering(accounts: list[dict]):
    asked = []

    def ask(system: str, prompt: str, max_tokens: int) -> dict:
        asked.append((system, prompt))
        return {"accounts": accounts}

    return ask, asked


class ChainAccountsTest(unittest.TestCase):
    def test_the_secretarys_word_names_the_owners_accounts(self) -> None:
        ask, asked = answering([{"channel": "Telegram", "account": "1105260105", "owner": True},
                                {"channel": "slack", "account": "U0883FQ3EM6", "owner": True}])
        found = chain_accounts(ask, "The secretary Lisa", LISA, for_owner=True)
        self.assertEqual([(f["channel"], f["account"], f["owner"], f["trusted"]) for f in found],
                         [("telegram", "1105260105", True, True), ("slack", "U0883FQ3EM6", True, True)])
        self.assertIn("speaks for the tenant owner", asked[0][0])

    def test_only_the_secretary_may_name_the_owner(self) -> None:
        ask, _ = answering([{"channel": "telegram", "account": "1105260105", "owner": True}])
        self.assertFalse(chain_accounts(ask, "The PM Pam", LISA, for_owner=False)[0]["owner"])

    def test_an_id_not_in_the_message_or_an_unknown_channel_is_dropped(self) -> None:
        ask, _ = answering([{"channel": "telegram", "account": "999999999", "owner": True},
                            {"channel": "zalo", "account": "1105260105"}, {"channel": "telegram", "account": "Thong Nguyen"}])
        self.assertEqual(chain_accounts(ask, "The secretary Lisa", LISA, for_owner=True), [])

    def test_a_message_with_no_account_isnt_asked_about(self) -> None:
        ask, asked = answering([])
        self.assertEqual(chain_accounts(ask, "The secretary Lisa", "Nhớ báo cáo tuần này nhé.", for_owner=True), [])
        self.assertEqual(asked, [])


class KeepChainWordTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Nathan", "role": "PROJECT_MANAGER"}, {"id": "u1", "name": "Thong", "emails": ["root@tamidi.com"]})

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def owners(self) -> list[str]:
        return sorted(identity.owner_emails(self.memory))

    def test_an_account_the_secretary_names_the_owners_is_the_owner(self) -> None:
        before = identity.resolve(self.memory, "telegram", "1105260105")
        self.assertFalse(before.owner)
        kept = keep_chain_word(self.memory, [{"channel": "telegram", "account": "1105260105", "email": "", "owner": True, "trusted": True}],
                               "the secretary Lisa", self.owners())
        self.assertEqual(len(kept), 1)
        sender = identity.resolve(self.memory, "telegram", "1105260105")
        self.assertTrue(sender.trusted)
        self.assertTrue(sender.owner)
        self.assertEqual(sender.email, "root@tamidi.com")

    def test_the_owners_yes_without_an_email_is_completed_by_the_chain(self) -> None:
        #-- the owner answered "yes, take it on" for the account: trusted on their word, no email, so not the owner yet
        identity.vouch(self.memory, "", True, "the tenant owner, in chat", [("telegram", "1105260105")])
        self.assertFalse(identity.resolve(self.memory, "telegram", "1105260105").owner)
        keep_chain_word(self.memory, [{"channel": "telegram", "account": "1105260105", "email": "", "owner": True, "trusted": True}],
                        "the secretary Lisa", self.owners())
        self.assertTrue(identity.resolve(self.memory, "telegram", "1105260105").owner)

    def test_the_chain_never_overrides_the_owners_word(self) -> None:
        identity.vouch(self.memory, "po@prochain.vn", False, "the tenant owner, in chat", [("telegram", "777777777")])
        keep_chain_word(self.memory, [{"channel": "telegram", "account": "777777777", "email": "po@prochain.vn", "owner": False, "trusted": True}],
                        "the secretary Lisa", self.owners())
        self.assertEqual(identity.resolve(self.memory, "telegram", "777777777").trust, "revoked")

    def test_someone_the_secretary_vouches_for_is_trusted_not_the_owner(self) -> None:
        keep_chain_word(self.memory, [{"channel": "telegram", "account": "555555555", "email": "tuyen@prochain.vn", "owner": False, "trusted": True}],
                        "the secretary Lisa", self.owners())
        sender = identity.resolve(self.memory, "telegram", "555555555")
        self.assertTrue(sender.trusted)
        self.assertFalse(sender.owner)
        self.assertEqual(sender.email, "tuyen@prochain.vn")


if __name__ == "__main__":
    unittest.main()
