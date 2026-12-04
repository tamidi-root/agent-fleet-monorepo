import base64
import os
import tempfile
import unittest

import dkim
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from agent_runtime import identity, ontology
from agent_runtime.learning import remember
from agent_runtime.memory import Memory

MESSAGE = (
    b"From: Thong <thong@tamidi.com>\r\n"
    b"To: lisa@tamidi.com\r\n"
    b"Subject: Contract\r\n"
    b"Message-ID: <1@tamidi.com>\r\n"
    b"\r\n"
    b"Lisa, please send the contract to Mai.\r\n"
)


def keypair(bits: int = 2048) -> tuple[bytes, bytes]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=bits)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption())
    public = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return private, b"v=DKIM1; k=rsa; p=" + base64.b64encode(public)


PRIVATE, RECORD = keypair()


def dns(records: dict[bytes, bytes]):
    def lookup(name: bytes, timeout: int = 5) -> bytes | None:
        return records.get(name)

    return lookup


def signed(message: bytes, domain: bytes = b"tamidi.com", **options) -> bytes:
    return dkim.sign(message, b"s1", domain, PRIVATE, include_headers=options.pop("headers", [b"from", b"to", b"subject"]), **options) + message


class EmailTest(unittest.TestCase):
    def check(self, raw: bytes, domain: bytes = b"tamidi.com") -> identity.EmailCheck:
        return identity.verify_email(raw, dns({b"s1._domainkey." + domain + b".": RECORD}))

    def test_a_valid_aligned_signature_is_the_sender(self) -> None:
        found = self.check(signed(MESSAGE))
        self.assertEqual((found.sender, found.trust, found.aligned), ("thong@tamidi.com", "trusted", True))

    def test_a_signature_from_another_domain_is_not_the_sender(self) -> None:
        found = self.check(signed(MESSAGE, b"mailer.example"), b"mailer.example")
        self.assertEqual(found.trust, "unverified")
        self.assertTrue(found.dkim)
        self.assertIn("not by tamidi.com", found.reason)

    def test_a_parent_domain_signature_is_aligned(self) -> None:
        raw = MESSAGE.replace(b"thong@tamidi.com", b"thong@mail.tamidi.com")
        self.assertEqual(self.check(signed(raw)).trust, "trusted")
        self.assertFalse(identity.aligned("mi.com", "tamidi.com"))

    def test_a_changed_body_or_from_fails(self) -> None:
        raw = signed(MESSAGE)
        self.assertEqual(self.check(raw.replace(b"to Mai", b"to Bob")).trust, "unverified")
        self.assertEqual(self.check(raw.replace(b"Thong <thong@", b"Boss <thong@")).trust, "unverified")

    def test_a_body_length_tag_is_refused(self) -> None:
        found = self.check(signed(MESSAGE, length=True))
        self.assertEqual(found.trust, "unverified")
        self.assertIn("l=", found.reason)

    def test_no_signature_two_froms_and_its_own_auth_results_are_unverified(self) -> None:
        self.assertEqual(self.check(MESSAGE).reason, "no DKIM signature")
        self.assertEqual(self.check(b"From: a@tamidi.com\r\n" + signed(MESSAGE)).trust, "unverified")
        forged = b"Authentication-Results: mx.tamidi.com; dkim=pass header.d=tamidi.com\r\n" + MESSAGE
        self.assertEqual(self.check(forged).trust, "unverified")

    def test_a_missing_key_is_unverified(self) -> None:
        self.assertEqual(identity.verify_email(signed(MESSAGE), dns({})).trust, "unverified")

    def test_lookalike_domains(self) -> None:
        known = {"tamidi.com"}
        self.assertEqual(identity.lookalike("tamldi.com", known), "tamidi.com")
        self.assertEqual(identity.lookalike("tаmidi.com", known), "tamidi.com")  # a Cyrillic a
        self.assertEqual(identity.lookalike("tamidii.com", known), "tamidi.com")
        self.assertIsNone(identity.lookalike("tamidi.com", known))
        self.assertIsNone(identity.lookalike("partner.vn", known))


class MemoryCase(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Lisa", "role": "SECRETARY", "email": "lisa@tamidi.com"}, {"id": "u1", "name": "Thong", "emails": ["Thong@Tamidi.com"]})

    def tearDown(self) -> None:
        self.memory.db.close()
        self.dir.cleanup()

    def trust_slack(self) -> None:
        self.memory.upsert("self_rule", "Slack is trusted", "Slack is a trusted channel.", 1.0, "chat", attrs={"kind": "trusted_channel", "channel": "slack"}, writer="owner")


class SenderTest(MemoryCase):
    def test_the_owner_and_self_are_known(self) -> None:
        self.assertEqual(identity.owner_emails(self.memory), {"thong@tamidi.com"})
        self.assertIn("I am Lisa", identity.self_text(self.memory))

    def test_an_email_from_the_owner(self) -> None:
        check = identity.EmailCheck("thong@tamidi.com", "tamidi.com", True, True, "trusted", "")
        self.assertTrue(identity.email_sender(self.memory, check).owner)
        fake = identity.EmailCheck("thong@tamldi.com", "tamldi.com", True, True, "trusted", "")
        self.assertEqual(identity.email_sender(self.memory, fake).trust, "suspect")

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

    def test_a_challenge_binds_only_the_account_it_was_for(self) -> None:
        code = identity.start_challenge(self.memory, "slack", "U2", "mai@partner.vn")
        self.assertEqual(identity.binding(self.memory, "slack", "U2").attrs["trust"], "unverified")
        self.assertIsNone(identity.answer_challenge(self.memory, "slack", "U3", f"here: {code}"))
        self.assertIsNone(identity.answer_challenge(self.memory, "slack", "U2", "WRONGONE"))
        self.assertEqual(identity.answer_challenge(self.memory, "slack", "U2", f"code {code.lower()}"), "mai@partner.vn")
        self.assertEqual(identity.binding(self.memory, "slack", "U2").attrs["verified_how"], "challenge")
        #-- once only
        self.assertIsNone(identity.answer_challenge(self.memory, "slack", "U2", code))
        self.trust_slack()
        #-- the code proves the email is theirs, not that they are trusted: that is the owner's or the chain's word
        self.assertEqual(identity.resolve(self.memory, "slack", "U2").trust, "unverified")
        identity.vouch(self.memory, "mai@partner.vn", True, "the PM Steve", how="chain")
        sender = identity.resolve(self.memory, "slack", "U2")
        self.assertEqual((sender.trust, sender.how), ("trusted", "chain"))

    def test_a_challenge_ends_after_five_wrong_answers(self) -> None:
        code = identity.start_challenge(self.memory, "slack", "U2", "mai@partner.vn")
        for _ in range(identity.CHALLENGE_TRIES):
            identity.answer_challenge(self.memory, "slack", "U2", "AAAAAAAA")
        self.assertIsNone(identity.answer_challenge(self.memory, "slack", "U2", code))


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
        self.assertEqual((node.attrs["email"], node.attrs["trust"]), ("thong@tamidi.com", "trusted"))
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
