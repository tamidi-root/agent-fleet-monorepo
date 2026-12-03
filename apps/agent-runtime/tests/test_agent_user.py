import os
import tempfile
import unittest
from unittest import mock

from agent_runtime import agent_user, inner


class AllowedTest(unittest.TestCase):
    def test_inside_and_outside(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as other:
            roots = [os.path.join(root, "work")]
            os.makedirs(roots[0])
            self.assertTrue(agent_user.allowed(os.path.join(roots[0], "a.txt"), roots))
            self.assertTrue(agent_user.allowed(roots[0], roots))
            self.assertFalse(agent_user.allowed(os.path.join(root, "work2", "a.txt"), roots))
            self.assertFalse(agent_user.allowed(os.path.join(roots[0], "..", "a.txt"), roots))
            self.assertFalse(agent_user.allowed("/opt/agent-runtime/src/agent_runtime/main.py", roots))
            #-- a link out of the workspace is followed
            os.symlink(other, os.path.join(roots[0], "out"))
            self.assertFalse(agent_user.allowed(os.path.join(roots[0], "out", "a.txt"), roots))


class RunAsTest(unittest.TestCase):
    def test_without_the_user_nothing_changes(self):
        with mock.patch.object(agent_user, "account", return_value=None):
            self.assertEqual(agent_user.run_as(["npx", "server"]), ["npx", "server"])

    def test_with_the_user(self):
        with mock.patch.object(agent_user, "account", return_value=object()):
            self.assertEqual(agent_user.run_as(["npx", "server"]), ["runuser", "-u", "agent", "--", "npx", "server"])


class FileEditorTest(unittest.TestCase):
    def test_outside_the_agents_folders_is_refused(self):
        from openhands.tools.file_editor.definition import FileEditorAction
        from openhands.sdk.tool import resolve_tool
        from openhands.sdk.tool.spec import Tool

        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory(dir=os.path.dirname(os.path.abspath(__file__))) as state:
            state_file = os.path.join(state, "memory.db")
            open(state_file, "w").close()
            conv_state = mock.Mock()
            conv_state.workspace.working_dir = work
            conv_state.agent.llm.vision_is_active.return_value = False
            with mock.patch.dict(os.environ, {"FLEET_STATE": state}):
                [tool] = resolve_tool(Tool(name=inner._file_editor_tool()), conv_state)
            self.assertEqual(tool.name, "file_editor")
            refused = tool.executor(FileEditorAction(command="view", path=state_file))
            self.assertTrue(refused.is_error)
            self.assertIn("outside your folders", refused.text)
            made = tool.executor(FileEditorAction(command="create", path=os.path.join(work, "a.txt"), file_text="hi"))
            self.assertFalse(made.is_error)
            with open(os.path.join(work, "a.txt")) as handle:
                self.assertEqual(handle.read(), "hi")


if __name__ == "__main__":
    unittest.main()
