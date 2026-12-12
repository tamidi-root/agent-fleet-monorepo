"""What a turn may do for its sender, by level (design/trust-levels-plan.md): everything for the tenant owner; the terminal
on a project for someone trusted there; look-ups for anyone else; work only for someone trusted on its project."""

import unittest

from agent_runtime import identity
from agent_runtime.memory import GENERAL
from agent_runtime.turn import Scope, work_refused

MINE = ["p-prochain", "p-textkit"]


def person(trust: str, *projects: str, owner: bool = False) -> identity.Sender:
    return identity.Sender("telegram", "tuyen@prochain.vn", "777", trust, owner=owner, projects=tuple(projects))


class ScopeTest(unittest.TestCase):
    def test_the_tenant_owner_has_everything(self) -> None:
        scope = Scope.of(person("trusted", identity.ALL_PROJECTS, owner=True), "p-textkit", MINE)
        self.assertEqual((scope.owner, scope.private, scope.tools), (True, True, "all"))

    def test_someone_trusted_on_a_project_has_the_terminal_there_only(self) -> None:
        po = person("trusted", "p-prochain")
        self.assertEqual((Scope.of(po, "p-prochain", MINE).tools, Scope.of(po, "p-prochain", MINE).project), ("all", "p-prochain"))
        self.assertFalse(Scope.of(po, "p-prochain", MINE).owner)
        self.assertEqual(Scope.of(po, "p-textkit", MINE).tools, "read_only")

    def test_a_conversation_not_placed_is_theirs_on_their_one_project(self) -> None:
        self.assertEqual(Scope.of(person("trusted", "p-prochain"), GENERAL, MINE).project, "p-prochain")
        self.assertEqual(Scope.of(person("trusted", "p-prochain", "p-textkit"), GENERAL, MINE).tools, "read_only")
        #-- trusted everywhere (before projects counted): the project has to be known first
        self.assertEqual(Scope.of(person("trusted", identity.ALL_PROJECTS), None, MINE).tools, "read_only")
        self.assertEqual(Scope.of(person("trusted", identity.ALL_PROJECTS), "p-textkit", MINE).tools, "all")

    def test_verified_and_teammates_look_up_only(self) -> None:
        self.assertEqual(Scope.of(person("verified"), "p-prochain", MINE).tools, "read_only")
        agent = identity.Sender("agent", "", "a2", "trusted", how="platform")
        self.assertEqual(Scope.of(agent, "p-prochain", MINE).tools, "read_only")


class WorkRefusedTest(unittest.TestCase):
    def test_work_is_for_someone_trusted_on_its_project(self) -> None:
        self.assertIsNone(work_refused(person("trusted", "p-prochain"), "p-prochain"))
        self.assertIn("aren't trusted on this project", work_refused(person("trusted", "p-prochain"), "p-textkit"))
        self.assertIn("known but not trusted", work_refused(person("verified"), "p-prochain"))
        self.assertIsNone(work_refused(person("trusted", identity.ALL_PROJECTS, owner=True), "p-textkit"))

    def test_a_teammate_may_always_hand_work_over(self) -> None:
        self.assertIsNone(work_refused(identity.Sender("agent", "", "a2", "trusted", how="platform"), "p-textkit"))


if __name__ == "__main__":
    unittest.main()
