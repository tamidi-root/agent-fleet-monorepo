"""After the merge (docs/agent-git-access-plan.md §3): a PM's host skills on its projects' work, whether it
may test production, a check job run in its task's work, and the review of code held until the release and acceptance end."""

import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import main
from agent_runtime.connectors import Offered
from agent_runtime.jobs import Job, Schedule
from agent_runtime.knowledge import Knowledge
from agent_runtime.memory import Memory
from agent_runtime.tasks import TaskLoop

SKILLS = [{"skillId": "task-protocol", "name": "task-protocol"}, {"skillId": "work-review", "name": "work-review"},
          {"skillId": "release-watch-github", "name": "release-watch-github"}, {"skillId": "release-watch-azure-devops", "name": "release-watch-azure-devops"},
          {"skillId": "acceptance-test", "name": "acceptance-test"}, {"skillId": "address-book", "name": "address-book"}]


def code_host(kind: str = "GITHUB", projects=("p1",), access: str = "READ_WRITE", skills=("release-watch-github",), id: str = "c1") -> Offered:
    #-- a code host whose tools the PM uses through the tenant owner's sign-in (a picker of repositories, read-write)
    return Offered(id=id, ref=f"r-{id}", name=kind.title(), kind=kind, access=access, auth="SHARED", details={}, shared=None,
                   projects=[{"projectId": project, "settings": {"picks": {"repositories": [{"id": "acme/shop", "name": "shop"}]}}} for project in projects],
                   connection=None, skills=list(skills), server=id, pickers=[{"key": "repositories", "git": True, "scopeArgs": {}}])


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.memory = Memory(os.path.join(self.dir.name, "memory.db"))
        self.addCleanup(self.memory.db.close)
        loop = TaskLoop.__new__(TaskLoop)
        loop.memory, loop.log, loop.state_dir = self.memory, (lambda _: None), self.dir.name
        loop.platform, loop.keys = mock.Mock(), mock.Mock()
        loop.running = None
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "name": "Steve", "role": "PROJECT_MANAGER"}, skills=SKILLS,
                                     connectors=SimpleNamespace(offered=[code_host(), code_host("AZURE_DEVOPS", ("p2",), "READ_WRITE",
                                                                                                                    ("release-watch-azure-devops",), "c2")]),
                                     spend_usd=0.0, knowledge=SimpleNamespace(projects=[]))
        self.loop = loop


class HostSkillsTest(Base):
    def on_demand(self, project: str | None) -> list[str]:
        return [skill["skillId"] for skill in self.loop.on_demand_skills(project=project)]

    def test_a_pm_loads_its_projects_host_skills_and_no_others(self) -> None:
        self.assertIn("release-watch-github", self.on_demand("p1"))
        self.assertNotIn("release-watch-azure-devops", self.on_demand("p1"))
        self.assertIn("release-watch-azure-devops", self.on_demand("p2"))
        self.assertNotIn("release-watch-github", self.on_demand("p2"))
        #-- no project: none of them; the others stay on demand
        self.assertNotIn("release-watch-github", self.on_demand(None))
        self.assertIn("acceptance-test", self.on_demand(None))

    def test_only_a_pm_and_only_skills_the_platform_gives(self) -> None:
        self.assertEqual(self.loop.project_skills("p1"), ["release-watch-github"])
        self.loop.agent.skills = [skill for skill in SKILLS if skill["skillId"] != "release-watch-github"]
        self.assertEqual(self.loop.project_skills("p1"), [])
        self.loop.agent.skills = SKILLS
        self.loop.agent.config = {**self.loop.agent.config, "role": "ENGINEER"}
        self.assertEqual(self.loop.project_skills("p1"), [])
        self.assertNotIn("release-watch-github", self.on_demand("p1"))


class ProductionTestingTest(unittest.TestCase):
    """Where a project runs is its knowledge (in memory); the platform keeps only whether its PM may test production."""

    def knowledge(self, project: dict) -> Knowledge:
        root = tempfile.mkdtemp()
        memory = Memory(os.path.join(root, "memory.db"))
        self.addCleanup(memory.db.close)
        knowledge = Knowledge(root, memory, lambda _: None)
        platform = mock.Mock()
        platform.call.side_effect = lambda method, path: {"projects": [project]} if path.endswith("projects") else {}
        knowledge.sync(platform, mock.Mock(), "t", [])
        return knowledge

    def test_the_project_info_says_when_its_pm_may_test_production(self) -> None:
        allowed = self.knowledge({"id": "p1", "name": "Shop", "pmMayTestProduction": True})
        self.assertTrue(allowed.projects[0]["pmMayTestProduction"])
        self.assertIn("Its PM may test production.", allowed.describe())
        not_allowed = self.knowledge({"id": "p1", "name": "Shop"})
        self.assertFalse(not_allowed.projects[0]["pmMayTestProduction"])
        self.assertNotIn("production", not_allowed.describe())


class CheckJobRoutingTest(unittest.TestCase):
    """A due check job runs in its task's work (with a terminal), not as a message turn; its slot marked first."""

    NOW = 1_764_900_000_000

    def setUp(self) -> None:
        self.ran = []
        rows = [{"id": "j1", "cron": "*/15 * * * *", "timezone": "UTC", "giver": {"agentId": "pm"}, "content": {"s": 1}, "enabled": True,
                 "createdAt": self.NOW - 3600_000, "taskId": "t1", "expiresAt": self.NOW + 3600_000}]

        def call(method, path, body=None, **kwargs):
            if path == "/agent-runtime/jobs":
                return {"version": 1, "jobs": rows}
            if path.endswith("/run"):
                self.ran.append(path)
                return {"ran": True}
            return {}

        agent = main.Agent.__new__(main.Agent)
        agent.config = {"tenantId": "t", "agentId": "pm", "jobsVersion": 1}
        agent.schedule = Schedule(call, lambda _: None)
        agent.keys = mock.Mock()
        agent.keys.open_json.return_value = {"what": "watch run 99", "task": "t1"}
        agent.sources = {"job": mock.Mock()}
        agent.receive = mock.Mock()
        agent.start_check = mock.Mock()
        agent.worker = None
        self.agent = agent

    def take(self) -> None:
        with mock.patch.object(main.time, "time", return_value=self.NOW / 1000):
            self.agent.take_jobs()

    def test_run_in_the_task_after_its_slot_is_marked(self) -> None:
        self.take()
        self.assertEqual(self.ran, ["/agent-runtime/jobs/j1/run"])
        job, slot = self.agent.start_check.call_args.args
        self.assertEqual((job.id, job.task_id, job.opened["what"], slot), ("j1", "t1", "watch run 99", self.NOW))
        self.agent.receive.assert_not_called()
        self.agent.sources["job"].incoming.assert_not_called()

    def test_waits_while_other_work_runs(self) -> None:
        self.agent.worker = mock.Mock()
        self.take()
        self.assertEqual(self.ran, [])
        self.agent.start_check.assert_not_called()
        self.agent.worker = None
        self.take()
        self.assertEqual(len(self.ran), 1)

    def test_the_worker_runs_the_check_and_frees_the_task(self) -> None:
        agent = main.Agent.__new__(main.Agent)
        agent.work = mock.Mock(running="t1")
        job = SimpleNamespace(id="j1", opened={"what": "x"})
        main.Agent.start_check(agent, job, 5)
        agent.worker.join(5)
        agent.work.check_task.assert_called_once_with(job, 5, {"what": "x"})
        self.assertIsNone(agent.work.running)


class CheckTaskTest(Base):
    def setUp(self) -> None:
        super().setUp()
        self.job = Job(id="j1", cron="*/15 * * * *", timezone="UTC", giver={"agentId": "pm"}, content={}, enabled=True, created_at=1, task_id="t1")
        self.schedule = mock.Mock(jobs={"j1": self.job})
        self.loop.agent.schedule = self.schedule
        self.task = {"id": "t1", "ref": "ref1", "status": "WAITING", "ownerAgentId": "pm", "projectId": "p1", "level": "ORDER"}
        self.loop.platform.call.side_effect = lambda method, path, body=None: self.task
        self.loop.content = lambda task: {"summary": "Ship checkout", "outcome": ["live on staging"]}
        self.loop.project_focus = lambda task: ""
        self.loop.work_system = lambda task: "system"
        self.loop.provider = lambda: SimpleNamespace(type="ANTHROPIC")
        self.loop.connector_options = mock.Mock(return_value=(None, {}, {"helpers": []}))
        self.loop.record_run = mock.Mock()

    def run_check(self, result: dict | None) -> mock.Mock:
        with mock.patch("agent_runtime.inner.run_agent", return_value=(result, 0.2)) as run, mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.check_task(self.job, 1_764_900_000_000, {"what": "Run 99 of acme/shop for merge abc123: finished → test staging"})
        return run

    def test_the_task_continues_with_the_jobs_note_and_its_computer(self) -> None:
        self.loop.hold_review("w1", "t1")
        run = self.run_check({"tool": "checked", "found": "still deploying"})
        args, kwargs = run.call_args
        self.assertIn("Run 99 of acme/shop for merge abc123", args[4])
        self.assertIn("hold in review until their release and acceptance end: w1", args[4])
        self.assertEqual(kwargs["toolset"], "manager")
        #-- a check run's tools (decide_review, its check jobs, screenshots) come from the toolbox for this kind of run (test_toolbox)
        self.loop.connector_options.assert_called_once_with(self.task, root=mock.ANY, kind="check", workspace=mock.ANY, may_browse=True)
        self.schedule.remove.assert_not_called()
        #-- no lease: nothing is handed in or changed on the task
        self.assertFalse([call for call in self.loop.platform.call.call_args_list if call.args[0] != "GET"])
        self.assertEqual(self.loop.running, self.task)

    def test_over_cancels_the_job(self) -> None:
        self.run_check({"tool": "checked", "found": "released and tested", "over": True})
        self.schedule.remove.assert_called_once_with("j1")

    def test_a_task_that_ended_takes_its_job_with_it(self) -> None:
        self.task = {**self.task, "status": "DONE"}
        run = self.run_check({"tool": "checked", "found": "x"})
        run.assert_not_called()
        self.schedule.remove.assert_called_once_with("j1")


class HeldReviewTest(Base):
    """The PM's review of an engineer's code: merged, released and acceptance-tested before a verdict, which can wait."""

    def setUp(self) -> None:
        super().setUp()
        self.child = {"id": "w1", "ref": "wref", "status": "REVIEW", "level": "WORK_ITEM", "parentId": "t1", "projectId": "p1", "ownerAgentId": "eng",
                      "createdByAgentId": "pm"}
        self.parent = {"id": "t1", "ref": "tref", "status": "WAITING", "ownerAgentId": "pm", "projectId": "p1"}
        self.puts = []

        def call(method, path, body=None):
            if method == "PUT":
                self.puts.append((path, body))
                return {"status": "DONE", "reopens": 0}
            return {"/agent-runtime/tasks/t1": self.parent, "/agent-runtime/tasks/w1": self.child}.get(path, {})

        self.loop.platform.call.side_effect = call
        self.loop.content = lambda task: {"summary": "Add checkout", "outcome": ["pays by card", "sends the receipt"]}
        self.loop.detail = lambda task_id: {"events": []}
        self.loop.system = mock.Mock(return_value="system")
        self.loop.provider = lambda: SimpleNamespace(type="ANTHROPIC")
        self.loop.connector_options = mock.Mock(return_value=(None, {}, {"helpers": []}))
        self.loop.seal = mock.Mock(return_value={"sealed": 1})
        self.loop.name_of = lambda agent_id: "Minh"
        self.loop.learn_for_layer = mock.Mock()
        self.loop.link = mock.Mock()
        self.loop.record_run = mock.Mock()
        self.schedule = mock.Mock(jobs={})
        self.loop.agent.schedule = self.schedule

    def review(self, result: dict | None) -> mock.Mock:
        with mock.patch("agent_runtime.inner.run_agent", return_value=(result, 0.3)) as run, mock.patch("agent_runtime.tasks.choose_model", return_value="m"):
            self.loop.review(self.child)
        return run

    def test_reviewed_with_its_computer_when_the_pm_merges_it(self) -> None:
        run = self.review({"tool": "submit_review", "verdict": "ACCEPT", "feedback": "merged, released, staging passed",
                           "criteria": [{"criterion": 0, "met": "yes"}, {"criterion": 1, "met": "yes"}]})
        args, kwargs = run.call_args
        self.assertEqual(kwargs["toolset"], "manager")
        self.assertIn("open the pull request from the engineer's branch", args[4])
        self.assertEqual([finisher.name for finisher in args[6]], ["submit_review", "hold_review"])
        self.assertEqual([body["review"]["verdict"] for path, body in self.puts if path == "/agent-runtime/tasks/w1"], ["ACCEPT"])
        #-- the run's tools are its own task's: a check job goes on the parent
        self.loop.connector_options.assert_called_once_with(self.parent, root=mock.ANY, kind="review", workspace=mock.ANY, may_browse=True)

    def test_held_without_a_verdict_until_a_check_job_decides(self) -> None:
        run = self.review({"tool": "hold_review", "why": "PR 12 merged; release run 99 on its deploy stage"})
        #-- no verdict: the engineer's task stays in review
        self.assertEqual(self.puts, [])
        self.assertEqual(self.loop.held_reviews(), {"w1": "t1"})
        hold = run.call_args.args[6][1]
        #-- held only once a check job on the PM's own task will decide it later
        self.assertIn("Set a check job first", hold.check({"why": "x"}))
        self.schedule.jobs = {"j1": Job(id="j1", cron="*/15 * * * *", timezone="UTC", giver={"agentId": "pm"}, content={}, enabled=True, created_at=1, task_id="t1")}
        self.assertIsNone(hold.check({"why": "x"}))

    def test_decided_later_from_the_pms_own_task(self) -> None:
        self.loop.hold_review("w1", "t1")
        decide = self.loop.decide_review_helper(self.parent)
        self.assertIn("give a verdict", decide.run({"task": "w1", "verdict": "REOPEN", "feedback": "x", "criteria": []}))
        said = decide.run({"task": "w1", "verdict": "REOPEN", "feedback": "staging: the receipt never arrives (screenshot staging-receipt)",
                           "criteria": [{"criterion": 0, "met": "yes"}, {"criterion": 1, "met": "no"}]})
        self.assertIn("Recorded: REOPEN on w1", said)
        #-- accepting it later needs the proof of the PM's own part, as at once
        self.loop.hold_review("w1", "t1")
        self.assertIn("release_evidence", decide.run({"task": "w1", "verdict": "ACCEPT", "feedback": "ok",
                                                      "criteria": [{"criterion": 0, "met": "yes"}, {"criterion": 1, "met": "yes"}]}))
        self.loop.hold_review("w1", None)
        self.assertEqual([body["review"]["verdict"] for _, body in self.puts], ["REOPEN"])
        self.assertEqual(self.loop.held_reviews(), {})
        #-- only its own work items in review
        self.child = {**self.child, "parentId": "other"}
        self.assertIn("isn't a work item you gave", decide.run({"task": "w1"}))

    def test_the_secretary_never_tests_it_judges_from_screenshots_and_knowledge(self) -> None:
        self.loop.agent.config = {**self.loop.agent.config, "role": "SECRETARY"}
        order = {**self.child, "level": "ORDER", "createdByAgentId": "sec", "ownerAgentId": "pm"}
        self.loop.last_event = mock.Mock(return_value=({}, {"evidence": [], "deployedUrl": "https://shop.example.com"}))
        self.loop.memory = mock.Mock()
        self.loop.memory.working_set.return_value = ["node"]
        self.loop.memory.render.return_value = "Checkout must support VND."
        self.loop.recall_in = mock.Mock(return_value="p1")
        self.loop.review_from_evidence = mock.Mock(return_value={"verdict": "ACCEPT"})
        self.loop.submit_verdict = mock.Mock()
        with mock.patch("agent_runtime.inner.run_agent") as run:
            self.loop.review(order)
        #-- deployed, and still no smoke test of its own
        run.assert_not_called()
        brief = self.loop.review_from_evidence.call_args.args[1]
        self.assertIn("You never test it yourself, in no environment", brief)
        self.assertIn("Checkout must support VND.", brief)
        self.assertEqual(self.loop.submit_verdict.call_args.args[5], "")
        self.assertFalse(hasattr(TaskLoop, "smoke_worthy"))

    def test_other_work_is_reviewed_as_before(self) -> None:
        self.loop.agent.connectors = SimpleNamespace(offered=[code_host(access="GIT")])
        self.assertIsNone(self.loop.release_parent(self.child))
        self.loop.agent.connectors = SimpleNamespace(offered=[code_host()])
        self.assertIsNotNone(self.loop.release_parent(self.child))
        self.assertIsNone(self.loop.release_parent({**self.child, "projectId": "p2"}))
        self.assertIsNone(self.loop.release_parent({**self.child, "level": "ORDER"}))
        self.loop.agent.config = {**self.loop.agent.config, "role": "SECRETARY"}
        self.assertIsNone(self.loop.release_parent(self.child))


if __name__ == "__main__":
    unittest.main()
