"""One planning call (Phase 9): clear enough, how long, what it needs, and how it is done, on the large model."""

import json
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import tasks
from agent_runtime.llm import ModelError, Provider
from agent_runtime.tasks import TaskLoop

PROVIDER = Provider("ANTHROPIC", ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])


class PlanTest(unittest.TestCase):
    def setUp(self) -> None:
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "name": "Pam", "role": "PROJECT_MANAGER", "projects": []},
                                     connectors=mock.Mock(ready=mock.Mock(return_value=[SimpleNamespace(server="notion", name="Notion")])))
        loop.log = lambda _: None
        loop.memory = mock.Mock()
        loop.platform = mock.Mock()
        loop.provider = mock.Mock(return_value=PROVIDER)
        loop.system = mock.Mock(return_value="system")
        loop.spend = mock.Mock()
        loop.engineers = mock.Mock(return_value=[{"id": "e1", "name": "Peter"}])
        loop.profile = mock.Mock(return_value="Peter: engineer")
        loop.project_features = mock.Mock(return_value=[])
        loop.project_focus = mock.Mock(return_value="")
        loop.name_of = lambda agent: "Sally"
        loop.report_up = mock.Mock()
        loop.ask_giver = mock.Mock()
        self.loop = loop
        self.task = {"id": "order", "level": "ORDER", "projectId": "p1"}
        self.content = {"summary": "Add Google sign-up", "outcome": ["A Google sign-up works"]}

    def plan(self, decided: dict, delegating: bool = True, first: bool = True, review: dict | None = None) -> tuple[dict, mock.Mock]:
        self.loop.should_delegate = mock.Mock(return_value=delegating)
        with mock.patch.object(tasks, "complete_json", return_value=(decided, 0.3)) as called:
            plan = self.loop.plan(self.task, self.content, [], review, first=first)
        return plan, called

    def test_one_call_on_the_large_model(self) -> None:
        _, called = self.plan({"how": "do"})
        called.assert_called_once()
        self.assertEqual(called.call_args.args[1], "claude-opus-5-5")
        self.loop.spend.assert_called_once_with(0.3)

    def test_the_first_plan_asks_everything_a_later_one_only_how(self) -> None:
        _, called = self.plan({"how": "do"})
        prompt = called.call_args.args[3]
        for asked in ('"clear"', '"hours"', '"deadline_ok"', '"browser"', '"connectors"', "notion (Notion)"):
            self.assertIn(asked, prompt)
        #-- skills aren't picked up front: the run loads them
        self.assertNotIn('"skills"', prompt)
        _, called = self.plan({"how": "do"}, first=False, review={"feedback": "the button is missing"})
        prompt = called.call_args.args[3]
        self.assertNotIn('"clear"', prompt)
        self.assertIn("REOPENED after review", prompt)

    def test_parts_only_when_the_team_can_take_them(self) -> None:
        part = {"to": "e1", "summary": "Add the button", "outcome": ["It signs in"]}
        plan, called = self.plan({"how": "parts", "parts": [part], "combine": True})
        self.assertEqual(plan["how"], "parts")
        self.assertEqual(plan["candidates"], [{"id": "e1", "name": "Peter"}])
        self.assertIn("integration part", called.call_args.args[3])
        self.assertIn("Peter: engineer", called.call_args.args[3])
        plan, called = self.plan({"how": "parts", "parts": [part]}, delegating=False)
        self.assertEqual(plan["how"], "do")
        self.assertNotIn('"parts"', called.call_args.args[3])
        plan, _ = self.plan({"how": "parts"})
        self.assertEqual(plan["how"], "do")

    def test_a_person_request_needs_the_request(self) -> None:
        plan, _ = self.plan({"how": "person", "ask": "Please add the scopes in the Lark admin console."})
        self.assertEqual((plan["how"], plan["ask"]), ("person", "Please add the scopes in the Lark admin console."))
        self.assertEqual(self.plan({"how": "person"})[0]["how"], "do")
        self.assertEqual(self.plan({"how": "whatever", "parts": [{"to": "e1"}]})[0]["how"], "parts")

    def test_every_plan_knows_who_can_do_what(self) -> None:
        _, called = self.plan({"how": "do"})
        prompt = called.call_args.args[3]
        self.assertIn("Who can do what:\n- You, a PM: drives a project's pull requests", prompt)
        self.assertIn("- An engineer: git over SSH only", prompt)
        self.assertIn("Only the tenant owner (a person): signing in to or re-authorizing a connector", prompt)
        #-- a PM never gives an engineer work on the code host: a review's part reads the code and hands in the comments
        self.assertIn("A part never asks an engineer to act on the code host", prompt)
        self.assertIn("the one request to the tenant owner", prompt)
        self.loop.agent.config["role"] = "ENGINEER"
        _, called = self.plan({"how": "do"}, delegating=False)
        prompt = called.call_args.args[3]
        self.assertTrue(prompt.split("Who can do what:\n")[1].startswith("- You, an engineer: git over SSH only"))
        self.assertIn("what only your PM can do (on the code host) is \"do\"", prompt)

    def test_the_plan_shows_the_latest_few_answers_not_all(self) -> None:
        #-- a loop of asks piled 170 answers on one task, all in every plan: $1.40 a call
        answers = [f"Q: re-authorize?\nA: answer {n}" for n in range(170)] + ["Q: re-authorize?\nA: answer 169"]
        self.loop.should_delegate = mock.Mock(return_value=False)
        with mock.patch.object(tasks, "complete_json", return_value=({"how": "do"}, 0.3)) as called:
            self.loop.plan(self.task, self.content, answers, None, first=False)
        prompt = called.call_args.args[3]
        self.assertIn("answer 169", prompt)
        self.assertIn("answer 165", prompt)
        self.assertNotIn("answer 164", prompt)
        self.assertEqual(prompt.count("answer 169"), 1)
        self.assertIn("(166 earlier answers left out)", prompt)
        self.assertIn("…", tasks.TaskLoop.answers_text(["Q: x\nA: " + "y" * 2000], "Answers:"))
        self.assertEqual(tasks.TaskLoop.answers_text([], "Answers:"), "")

    def test_the_plan_is_told_how_its_last_try_failed(self) -> None:
        self.loop.should_delegate = mock.Mock(return_value=False)
        self.loop.last_try_error = "ModelError: No valid JSON after a retry: it was cut off"
        with mock.patch.object(tasks, "complete_json", return_value=({"how": "do"}, 0.3)) as called:
            self.loop.plan(self.task, self.content, [], None, first=False)
        self.assertIn("Your last try at this task stopped with an error: ModelError: No valid JSON", called.call_args.args[3])

    def test_a_model_failure_says_it_couldnt_plan(self) -> None:
        self.loop.should_delegate = mock.Mock(return_value=False)
        with mock.patch.object(tasks, "complete_json", side_effect=ModelError("down")), self.assertRaises(ModelError) as raised:
            self.loop.plan(self.task, self.content, [])
        self.assertIn("couldn't plan", str(raised.exception))

    # -- settle: what the plan decided before the work starts --------------------------------------------------------

    def test_settle_keeps_what_the_work_needs_and_the_estimate(self) -> None:
        self.loop.memory.set_meta = mock.Mock()
        go = self.loop.settle(self.task, "lease", self.content, {"clear": True, "hours": 2, "connectors": ["notion", "jira"],
                                                                 "browser": False}, asked_before=False)
        self.assertTrue(go)
        kept = {call.args[0]: call.args[1] for call in self.loop.memory.set_meta.call_args_list}
        self.assertEqual((json.loads(kept["tools:order"]), kept["browser:order"]), (["notion"], "0"))
        self.assertNotIn("skills:order", kept)
        method, path, body = self.loop.platform.call.call_args.args
        self.assertEqual((method, path, sorted(body)), ("PUT", "/agent-runtime/tasks/order", ["estimate", "leaseToken"]))

    def test_unclear_work_is_recorded_and_refined_with_one_question(self) -> None:
        go = self.loop.settle(self.task, "lease", self.content, {"clear": False, "question": "Which Google account?", "hours": 1}, asked_before=False)
        self.assertFalse(go)
        self.loop.ask_giver.assert_called_once_with(self.task, "lease", self.content, "Which Google account?")
        #-- asked once already: it goes on with the answers
        self.loop.ask_giver.reset_mock()
        self.assertTrue(self.loop.settle(self.task, "lease", self.content, {"clear": False, "question": "Again?"}, asked_before=True))
        self.loop.ask_giver.assert_not_called()

    def test_a_tight_deadline_is_said_to_the_giver(self) -> None:
        self.loop.settle(self.task, "lease", self.content, {"clear": True, "deadline_ok": False, "deadline_note": "two days more"}, asked_before=False)
        self.assertIn("two days more", self.loop.report_up.call_args.args[1])


class HandleTaskTest(unittest.TestCase):
    """handle_task follows the one plan: do it, ask the person, or give out the parts."""

    def run_task(self, plan: dict, estimate: bool = False) -> TaskLoop:
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "PROJECT_MANAGER"})
        loop.log = lambda _: None
        loop.platform = mock.Mock()
        loop.content = mock.Mock(return_value={"summary": "x", "outcome": ["y"]})
        loop.detail = mock.Mock(return_value={"children": [], "events": []})
        loop.answers = mock.Mock(return_value=[])
        loop.last_event = mock.Mock(return_value=(None, None))
        loop.plan = mock.Mock(return_value=plan)
        loop.settle = mock.Mock(return_value=True)
        loop.do, loop.delegate, loop.ask_giver, loop.ask_person = mock.Mock(), mock.Mock(), mock.Mock(), mock.Mock()
        task = {"id": "t1", "kind": "WORK", **({"estimate": 1} if estimate else {})}
        with mock.patch.object(tasks, "LeaseKeeper"):
            loop.handle_task({"task": task, "leaseToken": "l"})
        return loop

    def test_each_way(self) -> None:
        self.run_task({"how": "do"}).do.assert_called_once()
        loop = self.run_task({"how": "parts", "parts": [{}]})
        self.assertEqual(loop.delegate.call_args.kwargs["plan"], {"how": "parts", "parts": [{}]})
        #-- only a person can: asked of the tenant owner (or the chat requester), never the agent that gave it, whose answer only
        #-- woke the work to ask again
        loop = self.run_task({"how": "person", "ask": "Approve it"})
        self.assertEqual(loop.ask_person.call_args.args[3], "Approve it")
        loop.ask_giver.assert_not_called()

    def test_a_spent_budget_blocks_the_task_before_any_model_call(self) -> None:
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "ENGINEER", "budgetCents": 10_000, "spendCents": 13_554}, spend_usd=0.0)
        loop.log = lambda _: None
        loop.platform = mock.Mock()
        loop.report_up = mock.Mock()
        loop.content = mock.Mock(return_value={"summary": "Review the PRs", "outcome": ["y"]})
        loop.plan, loop.answer = mock.Mock(), mock.Mock()
        loop.handle_task({"task": {"id": "t1", "kind": "WORK"}, "leaseToken": "l"})
        loop.platform.call.assert_called_once_with("PUT", "/agent-runtime/tasks/t1", {"leaseToken": "l", "status": "BLOCKED", "reason": tasks.BUDGET_CAP_REASON})
        loop.plan.assert_not_called()
        self.assertIn("budget is spent", loop.report_up.call_args.args[1])
        #-- a question too: answering is a model call
        loop.handle_task({"task": {"id": "q1", "kind": "QUESTION"}, "leaseToken": "l"})
        loop.answer.assert_not_called()
        #-- what is left counts what was spent since the last report
        loop.agent.config.update(spendCents=9_000)
        loop.agent.spend_usd = 9.99
        self.assertTrue(loop.budget_spent())
        loop.agent.spend_usd = 5.0
        self.assertFalse(loop.budget_spent())
        loop.agent.config.pop("budgetCents")
        self.assertFalse(loop.budget_spent())

    def test_settled_only_before_the_work_starts(self) -> None:
        self.run_task({"how": "do"}).settle.assert_called_once()
        loop = self.run_task({"how": "do"}, estimate=True)
        loop.settle.assert_not_called()
        self.assertFalse(loop.plan.call_args.kwargs["first"])

    def test_one_planning_call_and_the_old_ones_are_gone(self) -> None:
        loop = self.run_task({"how": "do"})
        loop.plan.assert_called_once()
        for gone in ("clear_and_estimate", "kind_of_work"):
            self.assertFalse(hasattr(TaskLoop, gone))


if __name__ == "__main__":
    unittest.main()


class HandInTest(unittest.TestCase):
    def test_the_last_hand_in_is_opened(self) -> None:
        """A review reads the last hand-in's sealed content (TaskLoop.event, the activity note, once hid the reader)."""
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"tenantId": "t1"})
        loop.open = mock.Mock(return_value={"evidence": []})
        events = [{"type": "HANDED_IN", "ref": "r1", "envelope": {"a": 1}}, {"type": "REVIEWED", "ref": "r2"}, {"type": "HANDED_IN", "ref": "r3", "envelope": {"a": 2}}]
        event, hand_in = loop.last_event({"id": "k1", "ref": "task-ref"}, events, "HANDED_IN")
        self.assertEqual((event["ref"], hand_in), ("r3", {"evidence": []}))
        loop.open.assert_called_once_with({"a": 2}, tasks.event_context("t1", "task-ref", "r3"))
        self.assertEqual(loop.last_event({"id": "k1", "ref": "task-ref"}, [], "HANDED_IN"), (None, None))


class NoShadowedMethodTest(unittest.TestCase):
    def test_no_attribute_set_on_a_loop_hides_one_of_its_methods(self) -> None:
        #-- `self.answered = set()` in __init__ hid the answered() helper: every plan crashed ('set' object is not callable),
        #-- and tests built the loop with __new__, so none saw it
        import ast
        import inspect
        import textwrap

        for cls in (TaskLoop,):
            tree = ast.parse(textwrap.dedent(inspect.getsource(cls)))
            set_on_self = {
                node.attr for node in ast.walk(tree)
                if isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store)
                and isinstance(node.value, ast.Name) and node.value.id == "self"
            }
            methods = {name for name, value in vars(cls).items() if callable(value) or isinstance(value, (staticmethod, classmethod, property))}
            self.assertEqual(set_on_self & methods, set(), f"{cls.__name__}: attributes hide methods")
