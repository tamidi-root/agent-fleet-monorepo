"""The toolbox: one place says which of our tools a run gets, for every kind of run (docs/agent-tools-plan.md)."""

from __future__ import annotations

import re
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, toolbox
from agent_runtime.inner import Helper
from agent_runtime.toolbox import CHECK, REVIEW, SMOKE, TASK, TURN, Offer, Situation, offered

OWNER = identity.Sender("console", "thong@tamidi.com", "u1", "trusted", owner=True)
OWNER_ON_SLACK = identity.Sender("slack", "thong@tamidi.com", "U1", "trusted", owner=True)
COLLEAGUE = identity.Sender("slack", "hanny@kmc.vn", "U9", "trusted")


def named(name: str, description: str = "") -> Helper:
    return Helper(name, description or name, {}, lambda args: "ok")


def stubbed() -> list[Offer]:
    """The offers with their rules, each building helpers named as it declares (and one dynamic tool where it has none)."""
    return [Offer(offer.names, lambda s, offer=offer, i=i: [named(name) for name in offer.names or (f"dynamic_{i}",)], offer.rule, offer.rules)
            for i, offer in enumerate(toolbox.OFFERS)]


def situation(kind: str, sender: identity.Sender | None = None, may_browse: bool = False, review: dict | None = None,
              own_job: str = "", jobs_here: bool = True, inboxes: bool = False, secretary: bool = False) -> Situation:
    from agent_runtime.turn import Scope

    batch = [SimpleNamespace(sender=sender, review=review, attachments=[])] if sender else []
    turns = SimpleNamespace(agent=SimpleNamespace(mail=SimpleNamespace(inboxes=["me@x.com"] if inboxes else []), secretarys_word=lambda first: secretary))
    source = SimpleNamespace(jobs_set_here=jobs_here, own_job=lambda first: own_job)
    return Situation(kind, mock.Mock(), {"id": "t1"}, root="/tmp/w", may_browse=may_browse, workspace=object(),
                     turns=turns if kind == TURN else None, batch=batch, source=source if kind == TURN else None,
                     scope=Scope.of(sender) if sender else None)


def names(s: Situation) -> set[str]:
    with mock.patch.object(toolbox, "OFFERS", stubbed()):
        helpers, _ = offered(s)
    return {helper.name for helper in helpers}


class SituationTest(unittest.TestCase):
    """What each kind of run gets: the rules, not the path that started the run."""

    def test_work_on_a_task(self) -> None:
        got = names(situation(TASK))
        self.assertTrue({"ask_owner", "hand_over_browser", "reply_owner", "request_install", "reply_in_thread", "save_screenshot",
                         "set_check_job", "cancel_job", "memory_write", "knowledge_write", "message_agent", "read_file"} <= got)
        self.assertFalse({"set_rule", "take_on_task", "decide_review", "smoke_test", "mail_search", "set_job"} & got)

    def test_the_other_background_runs(self) -> None:
        self.assertTrue({"decide_review", "reply_in_thread", "set_check_job", "hand_over_browser"} <= names(situation(CHECK)))
        review = names(situation(REVIEW))
        self.assertTrue({"set_check_job", "save_screenshot", "hand_over_browser"} <= review)
        self.assertFalse({"reply_in_thread", "decide_review"} & review)

    def test_a_smoke_test_has_only_its_one_tool(self) -> None:
        self.assertEqual(names(situation(SMOKE)), {"smoke_test"})

    def test_a_conversation_with_the_tenant_owner(self) -> None:
        for sender in (OWNER, OWNER_ON_SLACK):
            got = names(situation(TURN, sender, may_browse=True))
            self.assertTrue({"hand_over_browser", "set_rule", "vouch_for", "write_down", "take_on_task", "memory_write", "set_job", "message_agent"} <= got)
            #-- they are right there: nothing waits on them, and no work's thread or evidence
            self.assertFalse({"ask_owner", "reply_owner", "request_install", "reply_in_thread", "save_screenshot", "set_check_job"} & got)
        #-- the browser can't be opened (a task has it): no hand-over
        self.assertNotIn("hand_over_browser", names(situation(TURN, OWNER, may_browse=False)))
        self.assertTrue({"mail_search", "mail_read"} <= names(situation(TURN, OWNER, inboxes=True)))
        self.assertIn("review_handed_in", names(situation(TURN, OWNER, review={"taskId": "t1"})))

    def test_the_secretary_passes_on_the_tenant_owners_word_on_this_agents_work(self) -> None:
        teammate = identity.Sender("agent", "lisa@x.com", "lisa", "trusted", how="platform")
        self.assertNotIn("settle_task", names(situation(TURN, teammate)))
        got = names(situation(TURN, teammate, secretary=True))
        self.assertIn("settle_task", got)
        #-- only that: the tenant owner's other tools stay theirs
        self.assertFalse({"set_rule", "vouch_for", "write_down", "delegate"} & got)
        self.assertIn("settle_task", names(situation(TURN, OWNER)))

    def test_a_conversation_with_anyone_else_is_look_ups(self) -> None:
        got = names(situation(TURN, COLLEAGUE, may_browse=True))
        self.assertTrue({"memory_search", "recent_search", "knowledge_read", "read_file", "message_agent", "take_on_task", "set_job"} <= got)
        self.assertFalse({"memory_write", "knowledge_write", "disclosure_log", "my_profile", "hand_over_browser", "set_rule", "mail_search", "ask_owner"} & got)
        #-- the tenant owner's inboxes only for them
        self.assertNotIn("mail_search", names(situation(TURN, COLLEAGUE, inboxes=True)))

    def test_a_jobs_own_run_cancels_only_itself(self) -> None:
        got = names(situation(TURN, identity.Sender("agent", "", "a1", "trusted"), own_job="j7", jobs_here=False))
        self.assertIn("cancel_job", got)
        self.assertNotIn("set_job", got)

    def test_one_helper_per_name_and_withheld_says_why(self) -> None:
        for s in (situation(TASK), situation(TURN, OWNER, may_browse=True), situation(TURN, COLLEAGUE)):
            with mock.patch.object(toolbox, "OFFERS", stubbed()):
                helpers, withheld = offered(s)
            got = [helper.name for helper in helpers]
            self.assertEqual(len(got), len(set(got)))
            #-- nothing both offered and withheld; every withheld tool has a reason the agent can say
            self.assertFalse(set(got) & set(withheld))
            self.assertTrue(all(reason.strip() for reason in withheld.values()))


class DescriptionsTest(unittest.TestCase):
    """No tool a run gets sends the agent to one it doesn't get there: a description naming hand_over_browser in a run
    without it is how an agent ends up saying it can't, or claiming it did."""

    def descriptions(self) -> dict[str, str]:
        """Our tools' real descriptions, built from the real builders with just enough state."""
        from agent_runtime.tasks import TaskLoop
        from agent_runtime.turn import Turns

        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "PROJECT_MANAGER", "agentId": "a1"}, knowledge=SimpleNamespace(writes_company=True, writes_projects=True, projects=[]),
                                     schedule=mock.Mock(), channels=None)
        loop.project_name = lambda task: None
        loop.source_label = lambda servers: None
        shared = [*loop.knowledge_helpers(), *loop.memory_helpers({"id": "t1"}, []), *loop.owner_helpers()]
        turns = Turns.__new__(Turns)
        turns.agent = SimpleNamespace(channels=None, config={"agentId": "a1"})
        #-- by where they are built: a name can mean another tool elsewhere (cancel_job: a task's check job, a job's own run)
        return {
            "work": {helper.name: helper.description for helper in [*shared, *loop.check_job_helpers({"id": "t1"})]},
            "turn": {helper.name: helper.description for helper in [*shared, *turns.owners_word_helpers(),
                                                                       turns.take_on_helper(SimpleNamespace(), SimpleNamespace(), SimpleNamespace(took_on=None))]},
        }

    def test_no_description_names_a_tool_the_run_doesnt_get(self) -> None:
        by_kind = self.descriptions()
        #-- the ones that name other tools are what this guards: they are among those built
        self.assertTrue({"ask_owner", "hand_over_browser", "reply_owner", "set_check_job"} <= set(by_kind["work"]))
        self.assertTrue({"hand_over_browser", "set_rule", "take_on_task"} <= set(by_kind["turn"]))
        known = {name for offer in toolbox.OFFERS for name in offer.names}
        for s in (situation(TASK), situation(REVIEW), situation(CHECK), situation(TURN, OWNER, may_browse=True),
                  situation(TURN, OWNER_ON_SLACK, may_browse=True), situation(TURN, COLLEAGUE)):
            got = names(s)
            described = by_kind["turn" if s.kind == TURN else "work"]
            with self.subTest(kind=s.kind, sender=s.first.sender.channel if s.first else None):
                for tool in got & set(described):
                    mentioned = {name for name in known - {tool} if re.search(rf"\b{re.escape(name)}\b", described[tool])}
                    self.assertEqual(mentioned - got, set(), f"{tool}'s description names tools this run doesn't get")


class DescribeToolTest(unittest.TestCase):
    def test_a_withheld_tool_is_explained_not_denied(self) -> None:
        from agent_runtime.inner import OnDemand

        listed = OnDemand([named("memory_write")], None, [], {"hand_over_browser": "your browser can't be opened in this conversation"})
        said = listed.describe(["hand_over_browser"])
        self.assertIn("your browser can't be opened", said)
        self.assertIn("don't claim it was done", said)
        self.assertIn("your browser can't be opened", listed.call(mock.Mock(), "hand_over_browser", {}))


if __name__ == "__main__":
    unittest.main()
