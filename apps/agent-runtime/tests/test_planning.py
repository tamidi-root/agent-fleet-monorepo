"""A task's run decides as it goes (docs/planning-in-the-run-plan.md): it reads first, then estimates, asks (several
questions with options; the task waits and the answer resumes the same conversation), proposes a plan for big work,
gives parts out or does the work. No blind planning call before it."""

import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import inner, run_decisions, tasks
from agent_runtime.memory import Memory
from agent_runtime.tasks import TaskLoop

TEAM = [
    {"id": "pm", "name": "Pam", "role": "PROJECT_MANAGER", "manages": ["p1"], "projectIds": [], "status": "ACTIVE"},
    {"id": "sec", "name": "Lisa", "role": "SECRETARY", "manages": [], "projectIds": [], "status": "ACTIVE"},
    {"id": "e1", "name": "Peter", "role": "ENGINEER", "manages": [], "projectIds": ["p1"], "status": "ACTIVE"},
    {"id": "e2", "name": "Khoa", "role": "ENGINEER", "manages": [], "projectIds": ["p1"], "status": "ACTIVE"},
]


class FakeRun:
    """run_agent faked: `script` plays the model, calling the run's tools by name (a helper returns text; a finisher's
    check runs and, accepted, ends the run with its arguments)."""

    def __init__(self, script) -> None:
        self.script, self.calls = script, []

    def __call__(self, provider, model, extract, system, brief, workdir, finishers, **kwargs):
        self.calls.append({"brief": brief, "finishers": {f.name: f for f in finishers}, **kwargs})
        tools = {helper.name: helper.run for helper in kwargs.get("helpers") or []}
        ended = kwargs.get("ended")
        if ended is not None:
            ended.update(status="finished")

        def finish(name: str, args: dict):
            problem = self.calls[-1]["finishers"][name].check(args)
            return problem or {"tool": name, **args}

        return self.script(tools, finish, self.calls[-1]), 0.1


class RunTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        loop = TaskLoop.__new__(TaskLoop)
        loop.state_dir = folder.name
        loop.memory = Memory(os.path.join(folder.name, "memory.db"))
        loop.agent = SimpleNamespace(config={"tenantId": "t", "agentId": "pm", "name": "Pam", "role": "PROJECT_MANAGER", "projects": [{"id": "p1", "name": "Shop", "tags": []}]},
                                     spend_usd=0.0, thread_say=mock.Mock(return_value=False))
        loop.log = lambda _: None
        loop.platform = mock.Mock()
        loop.platform.call.side_effect = lambda method, path, body=None: {"id": f"q{len(loop.platform.call.call_args_list)}"} if method == "POST" else {}
        loop.team = mock.Mock(return_value={"members": TEAM})
        loop.provider = mock.Mock(return_value=tasks.Provider("ANTHROPIC", ["claude-sonnet-5-5"]) if hasattr(tasks, "Provider") else None)
        for name, value in {"work_system": "system", "on_demand_skills": [], "standing": "", "remembered": "", "project_focus": "", "log_skills": None,
                            "record_run": None, "report_up": None, "tell_owner": None, "event": None, "say_to": None, "note_task": "n", "link": None,
                            "sync_secretary": None, "learn": None, "spend": None, "seal": {"sealed": True}}.items():
            setattr(loop, name, mock.Mock(return_value=value))
        loop.connector_options = mock.Mock(return_value=(None, {}, {"helpers": []}))
        loop.hand_in = mock.Mock()
        loop.evidence_of = mock.Mock(return_value=[])
        self.loop = loop
        self.task = {"id": "order", "ref": "r", "level": "ORDER", "projectId": "p1", "createdByUserId": "u1"}
        self.content = {"summary": "Reopen the production module and put it on staging", "outcome": ["The module works on staging"]}

    def work(self, script, answers=None, task=None, children=None):
        fake = FakeRun(script)
        with mock.patch.object(inner, "run_agent", fake), mock.patch.object(tasks, "choose_model", return_value="m"):
            self.loop.do(task or self.task, "lease", self.content, answers or [], None, children or [])
        return fake


class DecideInTheRunTest(RunTest):
    def test_the_run_is_the_tasks_saved_conversation(self) -> None:
        run = self.work(lambda tools, finish, call: finish("ask", {"to": "giver", "questions": [{"question": "Which branch?", "options": ["erp-v2", "main"]}]}))
        call = run.calls[0]
        self.assertEqual((call["persist_key"], call["persist_dir"]), ("order", os.path.join(self.loop.state_dir, "conversations")))
        self.assertNotIn("sessions", call)
        #-- it looks before it decides, and knows who can do what
        self.assertIn("Look first", call["brief"])
        self.assertIn("Who can do what", call["brief"])

    def test_it_estimates_before_it_gives_anything_out_or_hands_in(self) -> None:
        def script(tools, finish, call):
            refused = finish("hand_in", {"evidence": [], "deliverables": []})
            self.assertIn("Estimate it first", refused)
            self.assertIn("Estimate it first", tools["give_part"]({"to": "Peter", "summary": "x", "outcome": ["y"], "context": "", "days": 1}))
            self.assertIn("about 2 hours", tools["estimate"]({"hours": 2, "deadline_ok": True}))
            self.assertIn("about 15 minutes", tools["estimate"]({"hours": 0.25, "deadline_ok": True}))
            return None
        self.work(script)
        estimate = [c.args[2] for c in self.loop.platform.call.call_args_list if c.args[0] == "PUT" and "estimate" in (c.args[2] or {})]
        self.assertEqual(len(estimate), 2)
        self.assertEqual(self.loop.memory.meta("hours:order"), "0.25")

    def test_its_tools_read_the_same_for_every_task_the_brief_names_who(self) -> None:
        #-- the tools start the cached prefix: who to ask or give parts to is in the brief, so two tasks share the cache
        seen = []

        def script(tools, finish, call):
            seen.append(({n: f.description for n, f in call["finishers"].items()}, {h.name: h.description for h in call["helpers"]}, call["brief"]))
            return None
        self.work(script)
        self.work(script, task={**self.task, "id": "other", "createdByUserId": None, "createdByAgentId": "s1"})
        (finishers_a, helpers_a, brief), (finishers_b, helpers_b, _) = seen
        for name in set(finishers_a) & set(finishers_b):
            self.assertEqual(finishers_a[name], finishers_b[name], name)
        self.assertEqual(helpers_a, helpers_b)
        self.assertIn("Whom you can give parts to (give_part), soonest free first: Peter (free now); Khoa (free now). They all have the same skills", brief)

    def test_it_estimates_in_agent_time(self) -> None:
        def script(tools, finish, call):
            description = next(h for h in call["helpers"] if h.name == "estimate").description
            self.assertIn("agent time, never a person's", description)
            #-- anchors, so a one-field change isn't estimated like a developer's afternoon
            self.assertIn("hide a field", description)
            self.assertIn("not waiting on CI", description)
            self.assertIn("more than about an hour of agent work", call["brief"])
            return None
        self.work(script)

    def test_a_tight_deadline_is_said_to_the_giver_at_once(self) -> None:
        self.work(lambda tools, finish, call: tools["estimate"]({"hours": 30, "deadline_ok": False, "deadline_note": "Two days, not one."}) and None)
        self.assertTrue(any("Two days, not one." in call.args[1] for call in self.loop.report_up.call_args_list))

    def test_questions_go_as_one_message_with_options_and_the_task_waits(self) -> None:
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h1"}])
        questions = [{"question": "Reopen it as it was, or with the new stock rules?", "options": ["As it was", "With the new rules"]},
                     {"question": "Which staging?", "options": []}]
        self.work(lambda tools, finish, call: finish("ask", {"to": "giver", "questions": questions}))
        text = self.loop.ask_person.call_args.args[3]
        self.assertIn("1. Reopen it as it was", text)
        self.assertIn("a) As it was", text)
        self.assertNotIn("(recommended)", text)
        self.assertIn("b) With the new rules", text)
        self.assertIn("2. Which staging?", text)
        self.assertEqual(self.loop.asked_log(self.task)[0]["child"], "h1")

    def test_an_ask_is_checked_before_it_goes(self) -> None:
        def script(tools, finish, call):
            self.assertIn("one option", finish("ask", {"to": "giver", "questions": [{"question": "Ok?", "options": ["yes"]}]}))
            self.assertIn("At most 4", finish("ask", {"to": "giver", "questions": [{"question": f"Q{n}?"} for n in range(5)]}))
            self.assertIn("Ask one of", finish("ask", {"to": "Bob", "questions": [{"question": "Q?"}]}))
            #-- what only the tenant owner can do, asked of a teammate, loops: refused
            self.assertIn("tenant owner", finish("ask", {"to": "Peter", "questions": [{"question": "Can you re-authorize the GitHub connector?"}]}))
            return None
        self.work(script)

    def test_the_same_question_twice_is_refused_with_its_answer(self) -> None:
        self.loop.memory.set_meta("asked:order", json.dumps([{"to": "Peter", "questions": [run_decisions.normalized("How does the stock module work?")], "child": "c1"}]))
        children = [{"id": "c1", "kind": "QUESTION", "status": "DONE", "ref": "x", "outputs": {"e": 1}}]
        self.loop.open = mock.Mock(return_value={"answer": "Through the ledger."})
        self.work(lambda tools, finish, call: self.assertIn("Through the ledger.", finish("ask", {"to": "Peter", "questions": [{"question": "How does the stock module work?"}]})), children=children)

    def test_after_five_asks_the_run_goes_on_with_what_it_has(self) -> None:
        self.loop.memory.set_meta("asked:order", json.dumps([{"to": "Peter", "questions": [f"q{n}"]} for n in range(5)]))
        self.work(lambda tools, finish, call: self.assertIn("no more", finish("ask", {"to": "Khoa", "questions": [{"question": "New one?"}]})))

    def test_a_teammate_gets_a_question_task_and_an_hour_later_its_pm_hears(self) -> None:
        self.loop.agent.config.update(agentId="sec", role="SECRETARY", name="Lisa")
        self.loop.ask_agent = mock.Mock(wraps=self.loop.ask_agent)
        self.work(lambda tools, finish, call: finish("ask", {"to": "Peter", "questions": [{"question": "Is the module behind a flag?", "options": ["Yes", "No"]}]}))
        self.assertEqual(self.loop.ask_agent.call_args.args[3], "e1")
        self.loop.send = mock.Mock()
        later = self.loop.agent_asks()[0]["at"] + run_decisions.ESCALATE_AFTER_S + 1
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"status": "READY"}
        self.loop.tend_asks(now=later)
        self.assertEqual(self.loop.send.call_args.args[0], "pm")
        self.assertIn("hasn't answered", self.loop.send.call_args.args[1])
        self.loop.tend_asks(now=later + 3600)
        self.loop.send.assert_called_once()

    def test_a_person_is_reminded_once_in_the_day(self) -> None:
        self.loop.memory.set_meta("asks", json.dumps([{"help": "h1", "task": "order", "question": "Which branch?", "summary": "x", "who": "owner",
                                                       "channel": "telegram", "place": {"chat": 1}, "at": 1000}]))
        with mock.patch.object(TaskLoop, "local_hour", return_value=3):
            self.loop.tend_asks(now=1000 + run_decisions.REMIND_AFTER_S + 1)
        self.loop.say_to.assert_not_called()
        with mock.patch.object(TaskLoop, "local_hour", return_value=10):
            self.loop.tend_asks(now=1000 + run_decisions.REMIND_AFTER_S + 1)
            self.loop.tend_asks(now=1000 + run_decisions.REMIND_AFTER_S + 7200)
        self.loop.say_to.assert_called_once()
        self.assertIn("Which branch?", self.loop.say_to.call_args.args[2])

    def test_questions_waiting_in_one_place_get_one_reminder_and_closed_ones_none(self) -> None:
        place = {"channel": "slack", "place": {"channel": "C1", "threadTs": "1.0"}, "who": "owner", "at": 1000}
        self.loop.memory.set_meta("asks", json.dumps([{**place, "help": "h1", "task": "a", "question": "Which branch?", "summary": "x"},
                                                      {**place, "help": "h2", "task": "b", "question": "Which staging?", "summary": "y"},
                                                      {**place, "help": "h3", "task": "c", "question": "Answered already?", "summary": "z"}]))
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"status": "DONE" if path.endswith("/h3") else "BLOCKED"}
        with mock.patch.object(TaskLoop, "local_hour", return_value=10):
            self.loop.tend_asks(now=1000 + run_decisions.REMIND_AFTER_S + 1)
            self.loop.tend_asks(now=1000 + run_decisions.REMIND_AFTER_S + 600)
        self.loop.say_to.assert_called_once()
        said = self.loop.say_to.call_args.args[2]
        self.assertIn("Which branch?", said)
        self.assertIn("Which staging?", said)
        self.assertNotIn("Answered already?", said)

    def test_the_answer_resumes_the_same_conversation_with_only_whats_new(self) -> None:
        self.loop.memory.set_meta("answers-seen:order", "1")
        answers = ["Q: Which branch?\nA: main", "Q: Which staging?\nA: erp-staging"]
        run = self.work(lambda tools, finish, call: None, answers=answers, task={**self.task, "estimate": 1})
        resumed = run.calls[0]["brief_continued"]
        self.assertIn("erp-staging", resumed)
        self.assertNotIn("A: main", resumed)
        self.assertEqual(self.loop.memory.meta("answers-seen:order"), "2")

    def test_big_work_for_the_owner_waits_for_their_go_before_parts_go_out(self) -> None:
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h9"}])

        def plan_it(tools, finish, call):
            tools["estimate"]({"hours": 12, "deadline_ok": True})
            tools["give_part"]({"to": "Peter", "summary": "Re-enable the module", "outcome": ["It builds"], "context": "", "days": 1})
            tools["give_part"]({"to": "Khoa", "summary": "Deploy to staging", "outcome": ["It runs on staging"], "context": "", "days": 1})
            self.assertIn("propose_plan", finish("wait_for_parts", {"plan": "two parts", "combine": False}))
            #-- the closing question and its answers are the run's, in the giver's language: none, and it is refused
            self.assertIn("giver's language", finish("propose_plan", {"plan": "Peter bật lại module, Khoa deploy."}))
            return finish("propose_plan", {"plan": "Peter bật lại module, Khoa deploy.", "question": "Em làm tiếp, hay anh muốn đổi gì?",
                                           "go": "Làm tiếp", "change": "Đổi (nói rõ)"})
        self.work(plan_it)
        text = self.loop.ask_person.call_args.args[3]
        self.assertEqual(text, "Peter bật lại module, Khoa deploy.\n\nEm làm tiếp, hay anh muốn đổi gì?\n   a) Làm tiếp\n   b) Đổi (nói rõ)")

        #-- their go comes back as an answer: the run goes on, and now the parts go out
        self.loop.create_parts = mock.Mock()

        def go(tools, finish, call):
            #-- still offered (the saved conversation resumes only with the tools it had), and refused
            self.assertIn("already said go", finish("propose_plan", {"plan": "again"}))
            tools["give_part"]({"to": "Peter", "summary": "Re-enable the module", "outcome": ["It builds"], "context": "", "days": 1})
            tools["give_part"]({"to": "Khoa", "summary": "Deploy to staging", "outcome": ["It runs on staging"], "context": "", "days": 1})
            return finish("wait_for_parts", {"plan": "two parts", "combine": False})
        self.work(go, answers=["Q: Peter bật lại module…\nA: a) Làm tiếp"], task={**self.task, "estimate": 1})
        parts = self.loop.create_parts.call_args.args[3]
        self.assertEqual([part["to"] for part in parts], ["e1", "e2"])

    def test_a_tasks_tools_stay_the_same_on_every_run_so_its_conversation_resumes(self) -> None:
        #-- OpenHands refuses to resume a conversation that lost a tool ("tools were removed mid-conversation"): the run
        #-- after the go had no estimate and no propose_plan, so it started afresh and forgot what it had found
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h9"}])
        self.loop.create_parts = mock.Mock()
        seen: list[set[str]] = []

        def first(tools, finish, call):
            seen.append(set(tools) | set(call["finishers"]))
            tools["estimate"]({"hours": 12, "deadline_ok": True})
            return finish("propose_plan", {"plan": "Two parts.", "question": "Go ahead?", "go": "Go ahead", "change": "Change it"})

        def after_go(tools, finish, call):
            seen.append(set(tools) | set(call["finishers"]))
            self.assertIn("Recorded", tools["estimate"]({"hours": 14, "deadline_ok": True}))
            return None
        self.work(first)
        self.loop.memory.set_meta("browser:order", "1")
        self.work(after_go, answers=["Q: My plan…\nA: Go ahead"], task={**self.task, "estimate": 1})
        self.assertEqual(seen[0], seen[1])
        self.assertTrue({"estimate", "propose_plan", "need_browser", "give_part", "wait_for_parts", "ask", "hand_in"} <= seen[0])

    def test_a_change_is_not_a_go_the_plan_is_asked_again(self) -> None:
        #-- "Change it → message Lisa" counted as a go: the work started unchanged
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h9"}])
        self.loop.create_parts = mock.Mock()
        self.work(lambda tools, finish, call: (tools["estimate"]({"hours": 12, "deadline_ok": True}), finish("propose_plan", {"plan": "Two parts.", "question": "Go ahead, or what should change?", "go": "Go ahead", "change": "Change it (say how)"}))[1])

        def after_change(tools, finish, call):
            self.assertIn("didn't say go", call["brief_continued"])
            self.assertIn("em nhắn cho Lisa đi", call["brief_continued"])
            #-- not approved: parts don't go out, the plan goes again
            tools["give_part"]({"to": "Peter", "summary": "A", "outcome": ["a"], "context": "", "days": 1})
            tools["give_part"]({"to": "Khoa", "summary": "B", "outcome": ["b"], "context": "", "days": 1})
            self.assertIn("propose_plan", finish("wait_for_parts", {"plan": "two", "combine": False}))
            return finish("propose_plan", {"plan": "Two parts, Lisa told.", "question": "Go ahead, or what should change?", "go": "Go ahead", "change": "Change it (say how)"})
        self.work(after_change, answers=["Q: My plan…\nA: b) Change it (say how) → em nhắn cho Lisa đi"], task={**self.task, "estimate": 1})
        self.loop.create_parts.assert_not_called()
        self.assertEqual(self.loop.ask_person.call_count, 2)

    def test_their_own_words_are_read_for_a_go(self) -> None:
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h9"}])
        self.loop.create_parts = mock.Mock()
        self.loop.agent.ask = mock.Mock(return_value={"said": "go"})
        self.work(lambda tools, finish, call: (tools["estimate"]({"hours": 12, "deadline_ok": True}), finish("propose_plan", {"plan": "Two parts.", "question": "Go ahead, or what should change?", "go": "Go ahead", "change": "Change it (say how)"}))[1])

        def go(tools, finish, call):
            tools["give_part"]({"to": "Peter", "summary": "A", "outcome": ["a"], "context": "", "days": 1})
            tools["give_part"]({"to": "Khoa", "summary": "B", "outcome": ["b"], "context": "", "days": 1})
            return finish("wait_for_parts", {"plan": "two", "combine": False})
        answers = ["Q: My plan…\nA: ok, làm đi"]
        self.work(go, answers=answers, task={**self.task, "estimate": 1})
        self.loop.create_parts.assert_called_once()
        self.assertIn("ok, làm đi", self.loop.agent.ask.call_args.args[1])
        #-- read once: the next run doesn't ask again
        self.work(lambda tools, finish, call: None, answers=answers + ["Q: Which branch?\nA: main"], task={**self.task, "estimate": 1})
        self.assertEqual(self.loop.agent.ask.call_count, 1)

    def test_a_clear_order_starts_without_a_plan(self) -> None:
        #-- "hide the loss input, default 0%, then release staging": nothing for the tenant owner to choose, so no "go?"
        self.loop.ask_person = mock.Mock()
        self.loop.create_parts = mock.Mock()

        def script(tools, finish, call):
            self.assertNotIn("propose_plan", tools["estimate"]({"hours": 1.5, "deadline_ok": True, "clear_order": True}))
            tools["give_part"]({"to": "Khoa", "summary": "Hide the loss input", "outcome": ["hidden"], "context": "", "days": 1})
            return finish("wait_for_parts", {"plan": "one part", "combine": False})
        self.work(script)
        self.loop.create_parts.assert_called_once()
        self.loop.ask_person.assert_not_called()

    def test_an_order_with_choices_still_waits_for_a_go(self) -> None:
        self.loop.create_parts = mock.Mock()

        def script(tools, finish, call):
            self.assertIn("propose_plan", tools["estimate"]({"hours": 1.5, "deadline_ok": True, "clear_order": False}))
            tools["give_part"]({"to": "Khoa", "summary": "Hide the loss input", "outcome": ["hidden"], "context": "", "days": 1})
            self.assertIn("propose_plan", finish("wait_for_parts", {"plan": "one part", "combine": False}))
            return None
        self.work(script)
        self.loop.create_parts.assert_not_called()

    def test_a_change_and_a_go_in_one_answer_is_a_go_with_the_change(self) -> None:
        #-- "ẩn luôn lúc tạo và lúc edit" then "em cho làm đi" a second later: one answer, and never the plan asked again
        self.loop.memory.set_meta("approval:order", json.dumps({"answers_at": 0}))
        self.loop.agent.ask = mock.Mock(return_value={"said": "go_with_change"})
        self.loop.resume_note = ""
        answer = "Q: My plan…\nA: ẩn luôn lúc tạo và lúc edit\nem cho làm đi"
        self.assertTrue(self.loop.plan_approved(self.task, [answer], "the tenant owner"))
        self.assertIn("go_with_change", self.loop.agent.ask.call_args.args[1])
        self.assertIn("don't propose it again", self.loop.resume_note)
        self.assertTrue(json.loads(self.loop.memory.meta("approval:order"))["go"])

    def test_a_change_alone_is_planned_again(self) -> None:
        self.loop.memory.set_meta("approval:order", json.dumps({"answers_at": 0}))
        self.loop.agent.ask = mock.Mock(return_value={"said": "change"})
        self.assertFalse(self.loop.plan_approved(self.task, ["Q: My plan…\nA: ẩn luôn lúc tạo và lúc edit"], "the tenant owner"))
        self.assertEqual(self.loop.memory.meta("approval:order"), "null")

    def test_an_answer_that_cant_be_read_asks_the_plan_again(self) -> None:
        self.loop.memory.set_meta("approval:order", json.dumps({"answers_at": 0}))
        self.loop.agent.ask = mock.Mock(side_effect=tasks.ModelError("down"))
        self.assertFalse(self.loop.plan_approved(self.task, ["Q: My plan…\nA: sure but later"], "the tenant owner"))
        self.assertEqual(self.loop.memory.meta("approval:order"), "null")

    def test_a_rule_the_brief_doesnt_list_is_not_cited(self) -> None:
        #-- "per the standing decision" with no such rule: the engineer ran tests nobody asked for and ran out of steps
        def script(tools, finish, call):
            tools["estimate"]({"hours": 12, "deadline_ok": True})
            self.assertIn("my addition", finish("propose_plan", {"plan": "Nam does the source review per the standing decision (run the tests locally).", "question": "Go ahead, or what should change?", "go": "Go ahead", "change": "Change it (say how)"}))
            self.assertIn("my addition", tools["give_part"]({"to": "Peter", "summary": "Review #236", "outcome": ["Tests run locally per the standing decision"],
                                                             "context": "", "days": 1}))
            self.assertIn("noted", tools["give_part"]({"to": "Peter", "summary": "Review #236", "outcome": ["Findings as MUST/SHOULD/NIT"], "context": "", "days": 1}))
            return None
        self.work(script)
        self.loop.standing = mock.Mock(return_value="- Review PRs from the diff and CI, without local tests")
        self.loop.ask_person = mock.Mock()
        self.loop.asks = mock.Mock(return_value=[{"help": "h9"}])
        proposed: list = []
        self.work(lambda tools, finish, call: proposed.append(finish("propose_plan", {"plan": "Per the standing rule, from the diff and CI.", "question": "Go ahead, or what should change?", "go": "Go ahead", "change": "Change it (say how)"})) or proposed[-1],
                  task={**self.task, "estimate": 1})
        self.assertEqual(proposed[0]["tool"], "propose_plan")

    def test_work_an_agent_gave_needs_no_approval(self) -> None:
        self.loop.create_parts = mock.Mock()
        task = {**self.task, "createdByUserId": None, "createdByAgentId": "e1"}

        def script(tools, finish, call):
            self.assertNotIn("propose_plan", call["finishers"])
            tools["estimate"]({"hours": 12, "deadline_ok": True})
            tools["give_part"]({"to": "Peter", "summary": "A", "outcome": ["a"], "context": "", "days": 1})
            tools["give_part"]({"to": "Khoa", "summary": "B", "outcome": ["b"], "context": "", "days": 1})
            return finish("wait_for_parts", {"plan": "two", "combine": True})
        self.work(script, task=task)
        self.loop.create_parts.assert_called_once()

    def test_parts_are_checked_as_they_are_given(self) -> None:
        def script(tools, finish, call):
            tools["estimate"]({"hours": 2, "deadline_ok": True})
            self.assertIn("Give parts to: Peter, Khoa", tools["give_part"]({"to": "Lisa", "summary": "x", "outcome": ["y"], "context": "", "days": 1}))
            self.assertIn("expected outcome", tools["give_part"]({"to": "Peter", "summary": "x", "outcome": [], "context": "", "days": 1}))
            self.assertIn("Part 1 for Peter", tools["give_part"]({"to": "Peter", "summary": "x", "outcome": ["y"], "context": "", "days": 1}))
            self.assertIn("Dropped part 1", tools["drop_part"]({"number": 1}))
            self.assertIn("Give the parts first", finish("wait_for_parts", {"plan": "p", "combine": False}))
            return None
        self.work(script)

    def test_only_those_the_platform_lets_it_ask_are_offered(self) -> None:
        team = TEAM + [{"id": "e3", "name": "Lan", "role": "ENGINEER", "manages": [], "projectIds": ["p2"], "status": "ACTIVE"}]
        self.loop.team = mock.Mock(return_value={"members": team})
        self.work(lambda tools, finish, call: (self.assertIn("Ask one of", finish("ask", {"to": "Lan", "questions": [{"question": "Q?"}]})),
                                               self.assertNotIn("Lan", call["finishers"]["ask"].description)) and None)

    def test_an_engineer_has_no_parts_to_give(self) -> None:
        self.loop.agent.config.update(agentId="e1", role="ENGINEER", name="Peter")
        run = self.work(lambda tools, finish, call: (self.assertNotIn("give_part", tools), self.assertNotIn("wait_for_parts", call["finishers"])) and None)
        self.assertIn("ask", run.calls[0]["finishers"])

    def test_the_browser_is_added_when_the_run_needs_it_and_the_run_goes_on(self) -> None:
        steps = iter([lambda tools, finish, call: finish("need_browser", {"why": "test the page"}),
                      lambda tools, finish, call: (self.assertTrue(call["browser"]), self.assertIn("browser is ready", call["brief_continued"])) and None])
        fake = FakeRun(lambda tools, finish, call: next(steps)(tools, finish, call))
        with mock.patch.object(inner, "run_agent", fake), mock.patch.object(tasks, "choose_model", return_value="m"):
            self.loop.do(self.task, "lease", self.content, [], None, [])
        self.assertEqual([call["browser"] for call in fake.calls], [False, True])

    def test_the_run_is_told_how_its_last_try_failed(self) -> None:
        self.loop.last_try_error = "ModelError: No valid JSON after a retry: it was cut off"
        run = self.work(lambda tools, finish, call: None)
        self.assertIn("Your last try at this task stopped with an error: ModelError", run.calls[0]["brief"])


class QuestionRulesTest(unittest.TestCase):
    def test_questions_are_cleaned_and_numbered_with_the_recommendation_first(self) -> None:
        questions, problem = run_decisions.clean_questions([{"question": " Which? ", "options": ["A", "B", ""]}, {"question": ""}])
        self.assertIsNone(problem)
        self.assertEqual(questions, [{"question": "Which?", "options": ["A", "B"]}])
        self.assertEqual(run_decisions.questions_text(questions), "Which?\n   a) A\n   b) B")

    def test_approval_only_for_big_work_from_the_top(self) -> None:
        #-- agent time: an hour and a half of an agent's work is big, half an hour isn't
        self.assertTrue(run_decisions.needs_approval(True, 1.5, []))
        self.assertTrue(run_decisions.needs_approval(True, 0.5, ["e1", "e2"]))
        self.assertFalse(run_decisions.needs_approval(True, 0.5, ["e1", "e1"]))
        self.assertFalse(run_decisions.needs_approval(False, 40, ["e1", "e2"]))
        #-- a clear order ("hide X, default 0%, release staging") starts without a plan, up to the ceiling, for one person
        self.assertFalse(run_decisions.needs_approval(True, 1.5, ["e1"], clear_order=True))
        self.assertTrue(run_decisions.needs_approval(True, run_decisions.CLEAR_ORDER_MAX_HOURS + 1, ["e1"], clear_order=True))
        self.assertTrue(run_decisions.needs_approval(True, 0.5, ["e1", "e2"], clear_order=True))


class HandleTaskTest(unittest.TestCase):
    def test_work_goes_straight_to_its_run_and_the_blind_plan_is_gone(self) -> None:
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "PROJECT_MANAGER"})
        loop.log = lambda _: None
        loop.platform = mock.Mock()
        loop.content = mock.Mock(return_value={"summary": "x", "outcome": ["y"]})
        loop.detail = mock.Mock(return_value={"children": [{"id": "q", "kind": "QUESTION"}], "events": []})
        loop.answers = mock.Mock(return_value=[])
        loop.last_event = mock.Mock(return_value=(None, None))
        loop.do = mock.Mock()
        with mock.patch.object(tasks, "LeaseKeeper"):
            loop.handle_task({"task": {"id": "t1", "kind": "WORK"}, "leaseToken": "l"})
        loop.do.assert_called_once()
        self.assertEqual(loop.do.call_args.args[5], [{"id": "q", "kind": "QUESTION"}])
        for gone in ("plan", "settle", "should_delegate", "delegate", "own_part", "own_of"):
            self.assertFalse(hasattr(TaskLoop, gone), gone)

    def test_a_spent_budget_blocks_the_task_before_any_model_call(self) -> None:
        loop = TaskLoop.__new__(TaskLoop)
        loop.agent = SimpleNamespace(config={"role": "ENGINEER", "budgetCents": 10_000, "spendCents": 13_554}, spend_usd=0.0)
        loop.log = lambda _: None
        loop.platform = mock.Mock()
        loop.report_up = mock.Mock()
        loop.content = mock.Mock(return_value={"summary": "Review the PRs", "outcome": ["y"]})
        loop.do, loop.answer = mock.Mock(), mock.Mock()
        loop.handle_task({"task": {"id": "t1", "kind": "WORK"}, "leaseToken": "l"})
        loop.platform.call.assert_called_once_with("PUT", "/agent-runtime/tasks/t1", {"leaseToken": "l", "status": "BLOCKED", "reason": tasks.BUDGET_CAP_REASON})
        loop.do.assert_not_called()
        self.assertIn("budget is spent", loop.report_up.call_args.args[1])
        loop.handle_task({"task": {"id": "q1", "kind": "QUESTION"}, "leaseToken": "l"})
        loop.answer.assert_not_called()
        loop.agent.config.update(spendCents=9_000)
        loop.agent.spend_usd = 9.99
        self.assertTrue(loop.budget_spent())
        loop.agent.spend_usd = 5.0
        self.assertFalse(loop.budget_spent())
        loop.agent.config.pop("budgetCents")
        self.assertFalse(loop.budget_spent())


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


if __name__ == "__main__":
    unittest.main()
