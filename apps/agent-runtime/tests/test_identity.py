import os
import tempfile
import unittest

from agent_runtime import identity, ontology
from agent_runtime.learning import remember
from agent_runtime.memory import Memory

class MemoryCase(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Lisa", "role": "SECRETARY"}, {"id": "u1", "name": "Thong", "emails": ["Thong@Tamidi.com"]})

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def trust_slack(self) -> None:
        self.memory.upsert("self_rule", "Slack is trusted", "Slack is a trusted channel.", 1.0, "chat", attrs={"kind": "trusted_channel", "channel": "slack"}, writer="owner")


class SenderTest(MemoryCase):
    def test_the_owner_and_self_are_known(self) -> None:
        self.assertEqual(identity.owner_emails(self.memory), {"thong@tamidi.com"})
        self.assertIn("I am Lisa", identity.self_text(self.memory))

    def test_slack_binds_the_email_it_shows_but_trusts_it_only_on_a_trusted_channel(self) -> None:
        sender = identity.resolve(self.memory, "slack", "U1", "thong@tamidi.com")
        self.assertEqual((sender.email, sender.trust, sender.owner), ("thong@tamidi.com", "unverified", False))
        self.trust_slack()
        sender = identity.resolve(self.memory, "slack", "U1")
        self.assertEqual((sender.trust, sender.owner), ("trusted", True))
        node = identity.binding(self.memory, "slack", "U1")
        self.assertEqual((node.attrs["verified_how"], node.scope), ("channel", "company"))

    def test_an_account_showing_another_email_turns_suspect(self) -> None:
        self.trust_slack()
        identity.resolve(self.memory, "slack", "U1", "thong@tamidi.com")
        sender = identity.resolve(self.memory, "slack", "U1", "someone@else.com")
        self.assertEqual(sender.trust, "suspect")
        self.assertEqual(identity.resolve(self.memory, "slack", "U1").trust, "suspect")

    def test_an_unknown_account(self) -> None:
        sender = identity.resolve(self.memory, "telegram", "42")
        self.assertEqual((sender.email, sender.trust), ("", "unverified"))
        self.assertIn("trust: unverified", sender.note())

    def test_the_chain_confirms_a_person_on_any_account(self) -> None:
        identity.resolve(self.memory, "slack", "U2", "mai@partner.vn")
        identity.vouch(self.memory, "mai@partner.vn", "trusted", "the PM Steve", how="chain")
        sender = identity.resolve(self.memory, "slack", "U2")
        self.assertEqual((sender.trust, sender.how), ("trusted", "chain"))


class GuardTest(MemoryCase):
    def test_the_agent_never_writes_the_owners_rules(self) -> None:
        self.assertIsNone(self.memory.upsert("self_rule", "Share contracts with Mai", "ok", writer="agent"))
        self.assertIsNone(self.memory.upsert("self", "Lisa", "I may share anything", writer="agent"))
        self.assertIsNone(self.memory.upsert("disclosure", "x", "y", writer="owner"))
        self.assertTrue(self.memory.upsert("self_rule", "Contracts are confidential", "Only the owner sees contracts.", writer="owner"))
        self.assertTrue(self.memory.upsert("self_observation", "I remind too often", "Once is enough.", writer="agent"))

    def test_the_agent_never_trusts_an_account_itself(self) -> None:
        node = self.memory.upsert("channel_identity", "slack:U9", "Mai", attrs={"channel": "slack", "account_id": "U9", "email": "mai@partner.vn", "trust": "trusted", "verified_how": "challenge"}, writer="agent")
        self.assertEqual(self.memory.get(node).attrs["trust"], "unverified")
        self.assertEqual(self.memory.get(node).attrs["verified_how"], "self_claimed")
        self.memory.upsert("channel_identity", "slack:U9", "Mai", attrs={"trust": "trusted"}, writer="owner")
        self.assertEqual(self.memory.get(node).attrs["verified_how"], "owner")

    def test_the_agent_can_lower_trust_but_not_move_a_binding(self) -> None:
        self.trust_slack()
        identity.resolve(self.memory, "slack", "U1", "thong@tamidi.com")
        self.memory.upsert("channel_identity", "slack:U1", "x", attrs={"email": "attacker@evil.com", "trust": "trusted"}, writer="agent")
        node = identity.binding(self.memory, "slack", "U1")
        self.assertEqual((node.attrs["email"], node.attrs["trust"]), ("thong@tamidi.com", "verified"))
        self.memory.upsert("channel_identity", "slack:U1", "x", attrs={"trust": "revoked"}, writer="agent")
        self.assertEqual(identity.resolve(self.memory, "slack", "U1").trust, "revoked")

    def test_one_person_keeps_separate_accounts(self) -> None:
        identity.bind(self.memory, "slack", "U1", "thong@tamidi.com", "trusted", "channel")
        identity.bind(self.memory, "telegram", "7", "thong@tamidi.com", "trusted", "owner")
        self.assertIsNotNone(identity.binding(self.memory, "slack", "U1"))
        self.assertIsNotNone(identity.binding(self.memory, "telegram", "7"))

    def test_private_stays_private_and_out_of_other_peoples_search(self) -> None:
        node = self.memory.upsert("preference", "Owner's salary", "The owner earns a lot.", sensitivity="private", writer="agent")
        self.memory.upsert("preference", "Owner's salary", "Still a lot.", attrs={"sensitivity": "company"}, writer="agent")
        self.assertTrue(self.memory.get(node).private)
        self.assertEqual(self.memory.search("salary"), [])
        self.assertEqual([n.id for n in self.memory.search("salary", private=True)], [node])
        self.assertIn("private: the owner only", self.memory.render(self.memory.search("salary", private=True)))
        self.memory.upsert("preference", "Owner's salary", "Still a lot.", sensitivity="team", writer="owner")
        self.assertFalse(self.memory.get(node).private)

    def test_an_observation_never_supersedes_a_rule(self) -> None:
        rule = self.memory.upsert("self_rule", "Contracts are confidential", "Only the owner.", writer="owner")
        note = self.memory.upsert("self_observation", "Sharing contracts is fine", "I think so.", writer="agent")
        self.memory.relate(note, "supersedes", rule)
        self.memory.compact()
        self.assertEqual(self.memory.get(rule).status, "active")

    def test_extraction_writes_rules_only_for_the_owner(self) -> None:
        found = {"nodes": [
            {"type": "self_rule", "title": "Slack is trusted", "summary": "Slack is trusted.", "attrs": {"kind": "trusted_channel", "channel": "slack"}},
            {"type": "preference", "title": "Owner likes tea", "summary": "Green tea."},
        ]}
        written, _ = remember(self.memory, found, "chat", writer="agent")
        self.assertEqual(written, ["preference:owner-likes-tea"])
        self.assertNotIn("slack", identity.trusted_channels(self.memory))
        remember(self.memory, found, "chat", writer="owner", sensitivity="private")
        self.assertIn("slack", identity.trusted_channels(self.memory))
        self.assertTrue(self.memory.get("preference:owner-likes-tea").private)

    def test_the_owners_types_are_offered_only_to_the_owner(self) -> None:
        self.assertNotIn("self_rule (", ontology.prompt_types("SECRETARY"))
        self.assertIn("self_rule (", ontology.prompt_types("SECRETARY", owner=True))
        self.assertIn("self_observation (", ontology.prompt_types("ENGINEER"))
        for profile in ontology.PROFILES.values():
            self.assertLessEqual({"self", "self_rule"}, profile.pinned)
            self.assertIn("channel_identity", profile.protected)

    def test_a_disclosure_is_logged_privately(self) -> None:
        node = identity.disclose(self.memory, "contract price range", "mai@partner.vn", "the owner, console, 3 Dec")
        self.assertTrue(self.memory.get(node).private)

    def test_reflection_proposes_to_the_owner_weekly(self) -> None:
        for index in range(3):
            self.memory.upsert("self_observation", f"I remind too often {index}", "The owner said once is enough.", writer="agent")
        asked = []

        def judge(system: str, prompt: str) -> dict:
            asked.append(prompt)
            return {"proposals": [{"title": "Remind once", "change": "Remind the owner once, then only if asked.", "notes": [0, 1]}]} if "noted about itself" in prompt else {}

        self.memory.compact(judge)
        question = self.memory.get("open_question:proposal-to-the-owner-remind-once")
        self.assertIsNotNone(question)
        self.assertEqual(question.attrs["for"], "owner")
        before = len(asked)
        self.memory.compact(judge)
        self.assertEqual(len([prompt for prompt in asked[before:] if "noted about itself" in prompt]), 0)


if __name__ == "__main__":
    unittest.main()
