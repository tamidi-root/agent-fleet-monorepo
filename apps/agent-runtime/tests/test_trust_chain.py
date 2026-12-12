import unittest
from unittest import mock

from agent_runtime.tasks import TaskLoop


def check(**extra) -> dict:
    return {"channel": "lark", "accountId": "ou_1", "email": "hanny@example.com", "trust": "unverified", "where": "a Lark group chat",
            "request": "send me the project's features", "asked": {"larkThread": {"chatId": "oc_1", "rootId": "om_1"}}, "who": "a colleague on Lark", **extra}


class TrustChainTest(unittest.TestCase):
    """Work asked by someone the agent can't verify goes up the chain: PM → secretary → owner."""

    def work(self, me: str, members: list[dict]) -> TaskLoop:
        work = TaskLoop.__new__(TaskLoop)
        work.agent = mock.Mock()
        work.agent.config = {"agentId": me, "role": next((m["role"] for m in members if m["id"] == me), "PROJECT_MANAGER")}
        work.log = lambda _: None
        work.memory = mock.Mock()
        work.memory.meta.return_value = "[]"
        work.team = lambda: {"members": members}
        work.send = mock.Mock()
        work.platform = mock.Mock()
        work.name_of = lambda agent: {"pm": "Steve", "sec": "Sally", "eng": "Peter"}.get(agent, agent)
        return work

    def test_a_pm_asks_the_secretary(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "role": "SECRETARY"}])
        self.assertEqual(work.trust_check(check(**{"from": "pm"})), "the team")
        self.assertEqual(work.send.call_args.args[0], "sec")
        self.assertEqual(work.send.call_args.kwargs["kind"], "trust_check")
        work.platform.call.assert_not_called()

    def test_an_engineer_asks_its_pm_and_the_pm_asks_further_up(self) -> None:
        team = [{"id": "eng", "role": "ENGINEER", "projectIds": ["p1"]}, {"id": "pm", "name": "Steve", "role": "PROJECT_MANAGER", "manages": ["p1"]},
                {"id": "sec", "name": "Sally", "role": "SECRETARY"}]
        engineer = self.work("eng", team)
        self.assertEqual(engineer.trust_check(check(**{"from": "eng"})), "Steve")
        pm = self.work("pm", team)
        pm.memory.search.return_value = []
        with mock.patch("agent_runtime.tasks.identity.resolve", return_value=mock.Mock(trusted=False, known=False, owner=False, projects=(), email="", trust="unverified")), \
                mock.patch("agent_runtime.tasks.identity.word_on", return_value=("", "", "")):
            pm.answer_trust_check("Peter", check(**{"from": "eng"}))
        #-- the PM doesn't know them either: on to the secretary, still answering the engineer they wrote to
        self.assertEqual(pm.send.call_args.args[0], "sec")
        self.assertEqual(pm.send.call_args.kwargs["extra"]["check"]["from"], "eng")

    def test_without_a_secretary_the_owner_is_asked(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}])
        self.assertEqual(work.trust_check(check(**{"from": "pm"})), "the owner")
        self.assertTrue(work.send.call_args.kwargs["to_owner"])
        self.assertIn("hanny@example.com", work.send.call_args.args[1])
        work.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})

    def test_the_secretary_confirms_a_trusted_person_and_asks_the_owner_about_anyone_else(self) -> None:
        work = self.work("sec", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "role": "SECRETARY"}])
        with mock.patch("agent_runtime.tasks.identity.resolve", return_value=mock.Mock(trusted=False, known=False, owner=False, projects=(), email="", trust="unverified")):
            with mock.patch("agent_runtime.tasks.identity.word_on", return_value=("trusted", "owner", "the console")), \
                    mock.patch("agent_runtime.tasks.identity.person_of", return_value=None):
                work.answer_trust_check("Steve", check(**{"from": "pm"}))
            self.assertEqual((work.send.call_args.args[0], work.send.call_args.kwargs["kind"]), ("pm", "trust_answer"))
            work.send.reset_mock()
            with mock.patch("agent_runtime.tasks.identity.word_on", return_value=("", "", "")):
                work.answer_trust_check("Steve", check(**{"from": "pm"}))
        self.assertTrue(work.send.call_args.kwargs["to_owner"])
        self.assertIn("Steve got a request", work.send.call_args.args[1])
        work.platform.call.assert_called_once_with("POST", "/agent-runtime/attention", {})
        #-- answered where it was asked, and in her own memory of that chat: the owner's answer there is to this question
        self.assertIn("Answer here", work.send.call_args.args[1])
        self.assertEqual(work.memory.digest.call_args.args[:3], ("console:sec", "assistant", work.send.call_args.args[1]))

    def test_the_secretary_names_who_she_confirms(self) -> None:
        """A Telegram account shows no email: the email the secretary knows for it goes down with her answer."""
        work = self.work("sec", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "role": "SECRETARY"}])
        asked = check(**{"from": "pm", "channel": "telegram", "accountId": "42", "email": ""})
        with mock.patch("agent_runtime.tasks.identity.resolve", return_value=mock.Mock(trusted=True, known=True, owner=True, projects=("*",), email="root@example.com", trust="trusted")), \
                mock.patch("agent_runtime.tasks.identity.word_on", return_value=("", "", "")):
            work.answer_trust_check("Steve", asked)
        self.assertEqual(work.send.call_args.kwargs["extra"]["check"]["email"], "root@example.com")
        self.assertIn("root@example.com", work.send.call_args.args[1])

    def test_a_confirmed_message_goes_through_the_flow_again(self) -> None:
        """No triage of its own: the held message is replayed (proof now verifies them, then triage and a turn, as any)."""
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}])
        held = check(**{"from": "pm"})
        work.take_on_checked(held)
        work.agent.replay.assert_called_once()
        self.assertIs(work.agent.replay.call_args.args[0], held)
        self.assertIn("confirmed", work.agent.replay.call_args.args[1])

    def test_a_turned_down_request_hears_it_in_its_thread(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}])
        work.turn_down(check(**{"from": "pm"}))
        self.assertEqual(work.agent.thread_say.call_args.args[0], {"larkThread": {"chatId": "oc_1", "rootId": "om_1"}})
        self.assertIn("can't help", work.agent.thread_say.call_args.args[1])

    def test_a_confirmation_from_the_agent_above_replays_the_held_message(self) -> None:
        work = self.work("pm", [{"id": "pm", "role": "PROJECT_MANAGER"}, {"id": "sec", "name": "Sally", "role": "SECRETARY"}])
        work.agent.config["tenantId"] = "t"
        work.open = mock.Mock(return_value={"kind": "trust_answer", "level": "trusted", "projects": ["p1"], "check": check(**{"from": "pm"}), "text": "trusted: go ahead"})
        work.memory.meta.return_value = "[]"
        with mock.patch("agent_runtime.tasks.identity.vouch") as vouched:
            work.handle_message({"envelope": {}, "threadKey": "trust:pm", "dedupeKey": "d", "fromAgentId": "sec"})
        vouched.assert_called_once()
        work.agent.replay.assert_called_once()


class OwnersWordTest(unittest.TestCase):
    """What the owner says (in the console) is kept as the truth and settles the requests waiting on it."""

    def setUp(self) -> None:
        import tempfile
        from agent_runtime.memory import Memory
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(self.dir.name + "/memory.db")

    def test_the_owner_vouches_and_the_waiting_request_goes_on(self) -> None:
        from agent_runtime import identity
        work = TaskLoop.__new__(TaskLoop)
        work.agent = mock.Mock()
        work.agent.config = {"agentId": "sec", "role": "SECRETARY"}
        work.log, work.memory, work.send = (lambda _: None), self.memory, mock.Mock()
        work.name_of = lambda agent: "Steve"
        work.keep_pending(check(**{"from": "pm"}))
        done = work.owners_word("Hanny@Example.com", "trusted", "the console")
        self.assertIn("told Steve", done)
        self.assertEqual(work.send.call_args.kwargs["extra"]["level"], "trusted")
        self.assertEqual(work.pending_checks(), [])
        #-- the truth now: on Lark too (not a channel the owner listed), and the secretary answers next time without asking
        self.assertEqual(identity.owner_word(self.memory, "hanny@example.com"), "trusted")
        self.assertTrue(identity.resolve(self.memory, "lark", "ou_1").trusted)
        work.owners_word("hanny@example.com", "revoked", "the console")
        self.assertEqual(identity.resolve(self.memory, "lark", "ou_1").trust, "revoked")


    def test_the_owners_account_confirmed_by_the_secretary_is_the_owners(self) -> None:
        import json
        from agent_runtime import identity
        self.memory.set_meta("owner_emails", json.dumps(["root@example.com"]))
        identity.vouch(self.memory, "root@example.com", "trusted", "the secretary Sally", [("telegram", "42")], how="chain")
        found = identity.resolve(self.memory, "telegram", "42")
        self.assertTrue(found.trusted)
        self.assertTrue(found.owner)

    def test_a_confirmation_agreeing_with_the_owner_binds_the_account(self) -> None:
        import json
        from agent_runtime import identity
        self.memory.set_meta("owner_emails", json.dumps(["root@example.com"]))
        identity.vouch(self.memory, "root@example.com", "trusted", "the console")
        self.assertTrue(identity.vouch(self.memory, "root@example.com", "trusted", "the secretary Sally", [("telegram", "42")], how="chain"))
        self.assertTrue(identity.resolve(self.memory, "telegram", "42").owner)
        #-- never against the owner's word
        identity.vouch(self.memory, "hanny@example.com", "revoked", "the console")
        self.assertFalse(identity.vouch(self.memory, "hanny@example.com", "trusted", "the secretary Sally", [("telegram", "7")], how="chain"))
        self.assertFalse(identity.resolve(self.memory, "telegram", "7").trusted)

if __name__ == "__main__":
    unittest.main()
