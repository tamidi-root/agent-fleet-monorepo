import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import tasks
from agent_runtime.tasks import TaskLoop, clean_tags


class CleanTagsTest(unittest.TestCase):
    def test_tags_are_lower_case_words_joined_by_a_dash(self) -> None:
        self.assertEqual(clean_tags(["Sign up", "sign-up", " Billing! ", "", 3, "a", "b", "c"]), ["sign-up", "billing", "3", "a", "b"])
        self.assertEqual(clean_tags(["Đăng ký"]), ["đăng-ký"])
        self.assertEqual(clean_tags("sign-up"), [])


class PmTagsTheBreakdownTest(unittest.TestCase):
    """A project's PM tags the order and each work item with the project's features when it breaks the order down."""

    def setUp(self) -> None:
        config = {"tenantId": "t", "agentId": "pm", "name": "Pam", "role": "PROJECT_MANAGER", "projects": [{"id": "p1", "name": "Shop", "tags": ["sign-up"]}]}
        self.loop = TaskLoop.__new__(TaskLoop)
        self.loop.agent = SimpleNamespace(config=config, thread_say=mock.Mock(return_value=False))
        self.loop.platform = mock.Mock()
        self.loop.platform.call.side_effect = lambda method, path, body=None: {"id": f"child-{len(self.created())}"} if method == "POST" else {}
        self.loop.memory = mock.Mock()
        self.loop.log = lambda _: None
        for name, value in {"engineers": [{"id": "e1"}, {"id": "e2"}], "profile": "", "provider": None, "system": "", "spend": None, "own_part": None,
                            "seal": {}, "link": None, "name_of": "Eve", "report_up": None, "tell_owner": None, "sync_secretary": None,
                            "should_delegate": True, "optional_skills": [], "project_focus": "", "project_features": ["sign-up"]}.items():
            setattr(self.loop, name, mock.Mock(return_value=value))
        self.task = {"id": "order", "projectId": "p1", "level": "ORDER"}
        self.content = {"summary": "Let people sign up with Google", "outcome": ["A Google sign-up works"], "context": ""}

    def created(self) -> list[dict]:
        return [call.args[2] for call in self.loop.platform.call.call_args_list if call.args[0] == "POST"]

    def plan(self, plan: dict) -> str:
        with mock.patch.object(tasks, "complete_json", return_value=(plan, 0.0)) as asked, mock.patch.object(tasks, "choose_model", return_value="m"):
            self.loop.delegate(self.task, "lease", self.content, [])
        return asked.call_args.args[3]

    def test_the_prompt_names_the_features_and_the_parts_and_order_are_tagged(self) -> None:
        part = {"summary": "Add the Google button", "outcome": ["The button signs in"], "context": "", "days": 1}
        prompt = self.plan({"parts": [{**part, "to": "e1", "tags": ["Sign up"]}, {**part, "to": "e2", "tags": ["Google Auth"]}], "tags": ["sign-up"]})
        self.assertIn("the features so far are sign-up", prompt)
        self.assertIn("never people, customers or anything secret", prompt)
        self.assertEqual([body.get("tags") for body in self.created()], [["sign-up"], ["google-auth"]])
        self.loop.platform.call.assert_any_call("PUT", "/agent-runtime/tasks/order/tags", {"tags": ["sign-up"]})

    def test_a_part_without_tags_takes_the_orders(self) -> None:
        part = {"to": "e1", "summary": "Add the Google button", "outcome": ["The button signs in"], "context": "", "days": 1}
        self.plan({"parts": [part], "tags": ["sign-up"]})
        self.assertEqual(self.created()[0]["tags"], ["sign-up"])

    def test_an_order_already_tagged_keeps_its_tags(self) -> None:
        self.task["tags"] = ["billing"]
        part = {"to": "e1", "summary": "Add the Google button", "outcome": ["The button signs in"], "context": "", "days": 1}
        self.plan({"parts": [part], "tags": ["sign-up"]})
        self.assertNotIn("PUT", [call.args[0] for call in self.loop.platform.call.call_args_list if call.args[1].endswith("/tags")])

    def test_the_secretary_doesnt_tag(self) -> None:
        self.loop.agent.config["role"] = "SECRETARY"
        self.loop.team = mock.Mock(return_value={"members": [{"id": "pm2", "role": "PROJECT_MANAGER", "manages": ["p1"]}]})
        self.loop.member = mock.Mock(return_value={"manages": ["p1"]})
        part = {"to": "pm2", "summary": "Run sign-up", "outcome": ["Sign-up ships"], "context": "", "days": 3}
        prompt = self.plan({"parts": [part], "tags": ["sign-up"]})
        self.assertNotIn("features", prompt)
        self.assertNotIn("tags", self.created()[0])
