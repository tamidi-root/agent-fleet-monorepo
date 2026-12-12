import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, people
from agent_runtime.memory import Memory
from agent_runtime.tasks import TaskLoop


class PeopleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        identity.seed_self(self.memory, {"name": "Steve", "role": "PROJECT_MANAGER", "email": "steve@tamidi.com"}, {"id": "u1", "name": "Thong", "emails": ["thong@tamidi.com"]})


class PersonHubTest(PeopleTest):
    """One person: every email that is theirs and their account on each channel, verified once for all of them."""

    def test_a_person_has_several_emails_and_an_account_per_channel(self) -> None:
        identity.map_account(self.memory, "slack", "U1", "Hanny Ngo", "hanny@kmc.vn", "the Slack workspace")
        identity.map_account(self.memory, "lark", "ou_1", "Hanny Ngo", "hanny@kmc.vn", "Lark: KMC_Tech", extra={"union_id": "on_1"})
        identity.vouch(self.memory, "hanny.bruco@gmail.com", "trusted", "the owner (console)", accounts=[("lark", "ou_1")])
        person = identity.person_of(self.memory, "hanny@kmc.vn")
        self.assertEqual(person.id, identity.person_of(self.memory, "hanny.bruco@gmail.com").id)
        self.assertEqual(person.id, identity.person_of(self.memory, channel="slack", account_id="U1").id)
        self.assertEqual(set(person.attrs["emails"].split(", ")), {"hanny@kmc.vn", "hanny.bruco@gmail.com"})
        self.assertEqual(set(person.attrs["accounts"].split(", ")), {"slack:U1", "lark:ou_1"})
        self.assertEqual((person.attrs["verified"], person.attrs["verified_source"]), ("true", "the owner (console)"))
        self.assertEqual(identity.binding(self.memory, "lark", "ou_1").attrs["union_id"], "on_1")
        #-- the owner's word on one email holds on the account the person has on another channel
        sender = identity.resolve(self.memory, "slack", "U1")
        self.assertEqual((sender.trust, sender.how), ("trusted", "owner"))

    def test_someone_on_the_map_is_unverified_and_the_map_never_changes_trust(self) -> None:
        self.assertTrue(identity.map_account(self.memory, "lark", "ou_2", "Peter", where="Lark: KMC_Tech"))
        node = identity.binding(self.memory, "lark", "ou_2")
        self.assertEqual((node.attrs["verified"], node.attrs.get("verified_source", ""), node.attrs["trust"]), ("false", "", "unverified"))
        self.assertEqual(identity.resolve(self.memory, "lark", "ou_2").trust, "unverified")
        identity.vouch(self.memory, "", "revoked", "the owner (console)", accounts=[("lark", "ou_2")])
        self.assertFalse(identity.map_account(self.memory, "lark", "ou_2", "Peter", where="Lark: Other"))
        node = identity.binding(self.memory, "lark", "ou_2")
        self.assertEqual(node.attrs["trust"], "revoked")
        self.assertIn("Lark: Other", node.attrs["seen_in"])

    def test_the_chain_verifies_but_never_overrides_the_owner(self) -> None:
        self.assertTrue(identity.vouch(self.memory, "mai@partner.vn", "trusted", "the secretary Sally", how="chain"))
        person = identity.person_of(self.memory, "mai@partner.vn")
        self.assertEqual((person.attrs["verified"], person.attrs["verified_source"], person.attrs["verified_how"]), ("true", "the secretary Sally", "chain"))
        identity.vouch(self.memory, "mai@partner.vn", "revoked", "the owner (console)")
        self.assertFalse(identity.vouch(self.memory, "mai@partner.vn", "trusted", "the PM Steve", how="chain"))
        self.assertEqual(identity.word_on(self.memory, "mai@partner.vn")[:2], ("revoked", "owner"))


class MapTest(PeopleTest):
    """An account met in a message (its sender, who it mentions) that isn't known yet is looked up once and mapped."""

    def test_slack_accounts_in_a_message_are_looked_up_once(self) -> None:
        users = {"U1": {"id": "U1", "profile": {"real_name": "Hanny", "email": "hanny@kmc.vn"}}, "B1": {"id": "B1", "is_bot": True}}
        with mock.patch.object(people.slack, "call", side_effect=lambda method, token, params: {"user": users[params["user"]]}) as asked:
            self.assertEqual(people.know_slack(self.memory, "xoxp", ["U1", "B1", "U9", "U1"], "Slack C1", me="U9"), 1)
            self.assertEqual(people.know_slack(self.memory, "xoxp", ["U1"], "Slack C1"), 0)
        self.assertEqual(asked.call_count, 2)
        node = identity.binding(self.memory, "slack", "U1")
        self.assertEqual((node.attrs["name"], node.attrs["verified"]), ("Hanny", "false"))
        self.assertIsNone(identity.binding(self.memory, "slack", "U9"))

    def test_a_sender_already_bound_still_gets_their_name_and_keeps_their_trust(self) -> None:
        identity.resolve(self.memory, "lark", "ou_1", "hanny@kmc.vn")
        with mock.patch.object(people.lark, "person", return_value={"name": "Hanny Ngo", "email": "hanny@kmc.vn", "union_id": "on_1"}):
            people.know_lark(self.memory, "https://open.larksuite.com", "u-1", ["ou_1", "ou_me"], "Lark oc_1", me="ou_me")
        node = identity.binding(self.memory, "lark", "ou_1")
        self.assertEqual((node.attrs["name"], node.attrs["seen_in"], node.attrs["verified_how"]), ("Hanny Ngo", "Lark oc_1", "channel"))
        self.assertIsNone(identity.binding(self.memory, "lark", "ou_me"))

    def test_lark_ids_are_kept_and_joined_to_the_person(self) -> None:
        with mock.patch.object(people.lark, "person", return_value={"name": "Peter", "email": "peter@kmc.vn", "user_id": "u_7", "union_id": "on_7"}):
            people.know_lark(self.memory, "https://open.larksuite.com", "u-1", ["ou_7"], "Lark oc_1")
        node = identity.binding(self.memory, "lark", "ou_7")
        self.assertEqual((node.attrs["user_id"], node.attrs["union_id"]), ("u_7", "on_7"))
        self.assertEqual(identity.person_of(self.memory, "peter@kmc.vn").id, identity.person_of(self.memory, channel="lark", account_id="ou_7").id)


class ChainAnswerTest(PeopleTest):
    """An answer from the agent above is kept as the person's verification; from anyone else it is not."""

    def loop(self, me: str, members: list[dict]) -> TaskLoop:
        work = TaskLoop.__new__(TaskLoop)
        work.agent = SimpleNamespace(config={"tenantId": "t", "agentId": me, "role": next(m["role"] for m in members if m["id"] == me)}, lark_say=mock.Mock(), record_task=mock.Mock(return_value="noted"),
                                     provider=mock.Mock())
        work.memory = self.memory
        work.log = lambda _: None
        work.team = lambda: {"members": members}
        work.name_of = lambda agent: {"pm": "Steve", "sec": "Sally", "eng": "Peter"}.get(agent, agent)
        return work

    def answer(self, work: TaskLoop, sender: str, trusted: bool = True) -> None:
        check = {"channel": "lark", "accountId": "ou_1", "email": "hanny@kmc.vn", "from": work.agent.config["agentId"], "asked": {"larkThread": {"chatId": "oc_1", "rootId": "om_1"}}}
        work.open = mock.Mock(return_value={"kind": "trust_answer", "text": "ok", "check": check, "level": "trusted" if trusted else "revoked", "projects": ["p1"]})
        with mock.patch("agent_runtime.tasks.relay_context", return_value=None):
            work.handle_message({"fromAgentId": sender, "threadKey": "t", "dedupeKey": "d", "envelope": {}})

    def team(self) -> list[dict]:
        return [{"id": "sec", "name": "Sally", "role": "SECRETARY"}, {"id": "pm", "name": "Steve", "role": "PROJECT_MANAGER", "manages": ["p1"]},
                {"id": "eng", "name": "Peter", "role": "ENGINEER", "projectIds": ["p1"]}, {"id": "eng2", "name": "Luna", "role": "ENGINEER", "projectIds": ["p1"]}]

    def test_the_secretarys_answer_verifies_the_person_for_a_pm(self) -> None:
        work = self.loop("pm", self.team())
        self.answer(work, "sec")
        person = identity.person_of(self.memory, "hanny@kmc.vn")
        self.assertEqual((person.attrs["verified"], person.attrs["verified_source"]), ("true", "the secretary Sally"))
        self.assertEqual(identity.resolve(self.memory, "lark", "ou_1").trust, "trusted")

    def test_a_peers_answer_lets_nothing_be_verified(self) -> None:
        work = self.loop("eng", self.team())
        self.answer(work, "eng2")
        self.assertIsNone(identity.person_of(self.memory, "hanny@kmc.vn"))
        self.assertEqual(identity.resolve(self.memory, "lark", "ou_1").trust, "unverified")

    def test_only_the_agents_above_count(self) -> None:
        engineer = self.loop("eng", self.team())
        self.assertEqual(engineer.above_me("pm")["name"], "Steve")
        self.assertEqual(engineer.above_me("sec")["name"], "Sally")
        self.assertIsNone(engineer.above_me("eng2"))
        self.assertIsNone(self.loop("sec", self.team()).above_me("pm"))
        other_pm = self.loop("eng", [*self.team()[:1], {"id": "pm", "role": "PROJECT_MANAGER", "manages": ["p2"]}, *self.team()[2:]])
        self.assertIsNone(other_pm.above_me("pm"))



class UnverifiedGuardTest(unittest.TestCase):
    def prompt(self, sender: identity.Sender) -> str:
        from agent_runtime.main import Agent

        agent = Agent.__new__(Agent)
        agent.config = {"name": "Steve", "role": "PROJECT_MANAGER", "email": "steve@tamidi.com"}
        agent.knowledge = mock.Mock(projects=[], describe=mock.Mock(return_value="prochain: the ERP, Peter and Luna on it"), project_name=mock.Mock(return_value="prochain"))
        agent.memory = mock.Mock(render=mock.Mock(return_value="- the status report is late"))
        agent.skills = []
        with mock.patch("agent_runtime.main.identity.self_text", return_value=""):
            return "\n\n".join(agent.system_prompt([object()], "", sender, "p1", team_chat=True))

    def test_an_unverified_sender_gets_a_reply_written_without_any_project_knowledge(self) -> None:
        said = self.prompt(identity.Sender("lark", "hanny.bruco@gmail.com", "ou_1", "unverified"))
        self.assertNotIn("Peter and Luna", said)
        self.assertNotIn("status report", said)
        self.assertNotIn("prochain", said)
        self.assertIn("This sender isn't verified", said)

    def test_a_verified_sender_gets_what_the_agent_knows(self) -> None:
        said = self.prompt(identity.Sender("lark", "hanny@kmc.vn", "ou_1", "trusted", how="chain"))
        self.assertIn("Peter and Luna", said)
        self.assertIn("status report", said)


if __name__ == "__main__":
    unittest.main()
