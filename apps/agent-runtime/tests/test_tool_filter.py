import importlib.util
import re
import unittest

from agent_runtime.inner import BROWSER_SET, tools_filter


@unittest.skipUnless(importlib.util.find_spec("openhands"), "the browser's tools come from openhands (in the runtime image)")
class ToolFilterTest(unittest.TestCase):
    """With a read-only connector, a run keeps only the tools that pass the filter: its own must all stay."""

    def test_the_browser_set_is_named_as_openhands_names_it(self) -> None:
        from openhands.tools.browser_use import BrowserToolSet

        self.assertEqual(BROWSER_SET, BrowserToolSet.name)

    def test_the_browsers_tools_pass_not_just_its_sets_name(self) -> None:
        keep = re.compile(tools_filter(["terminal", BROWSER_SET, "file_editor", "lark_sign_in"], ["lark_im_v1_chat_list"]))
        for tool in ("browser_navigate", "browser_click", "browser_type", "browser_get_state", "terminal", "file_editor", "lark_sign_in", "lark_im_v1_chat_list"):
            self.assertTrue(keep.match(tool), tool)

    def test_a_connectors_write_tools_stay_out(self) -> None:
        keep = re.compile(tools_filter(["terminal", BROWSER_SET], ["lark_im_v1_chat_list"]))
        self.assertIsNone(keep.match("lark_im_v1_message_create"))
        self.assertIsNone(keep.match("browser_tool_set_extra"))

    def test_no_browser_no_browser_tools(self) -> None:
        keep = re.compile(tools_filter(["terminal", "file_editor"], []))
        self.assertIsNone(keep.match("browser_navigate"))


@unittest.skipUnless(importlib.util.find_spec("openhands"), "the browser's tools come from openhands (in the runtime image)")
class SlackKeepsTheBrowserTest(unittest.TestCase):
    """A Slack connector turns the filter on (its own send tools stay out): the agent's browser must not go with them."""

    def test_with_slack_loaded_the_browser_stays_and_slacks_sends_go(self) -> None:
        from agent_runtime.connectors import SLACK_SENDS

        keep = re.compile(tools_filter(["terminal", BROWSER_SET, "slack_post"], [SLACK_SENDS + ".*"]))
        for tool in ("browser_navigate", "browser_click", "slack_post", "slack_search_messages"):
            self.assertTrue(keep.match(tool), tool)
        self.assertIsNone(keep.match("slack_send_message"))
