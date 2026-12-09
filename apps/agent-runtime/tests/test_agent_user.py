import os
import tempfile
import unittest
from unittest import mock

from agent_runtime import agent_user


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


if __name__ == "__main__":
    unittest.main()
