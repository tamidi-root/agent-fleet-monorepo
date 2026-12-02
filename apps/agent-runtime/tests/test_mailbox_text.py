import os
import tempfile
import unittest
from types import SimpleNamespace

from agent_runtime.inner import masked_args
from agent_runtime.tasks import TaskLoop


class MailboxTextTest(unittest.TestCase):
    def worker(self, secrets: str, mailbox: str | None) -> TaskLoop:
        worker = TaskLoop.__new__(TaskLoop)
        worker.agent = SimpleNamespace(secrets_dir=secrets, mailbox=mailbox, config={"role": "SECRETARY"})
        return worker

    def test_a_run_knows_its_mailbox_and_password_to_sign_in_itself(self) -> None:
        with tempfile.TemporaryDirectory() as secrets:
            with open(os.path.join(secrets, "mailbox-password"), "w", encoding="utf-8") as handle:
                handle.write("Changed-by-me-42\n")
            text = self.worker(secrets, "lisa@example.com").computer_text()
        self.assertIn("Your mailbox: lisa@example.com", text)
        self.assertIn("Its password: Changed-by-me-42 ", text)
        self.assertIn("don't hand that sign-in over to the owner unless the owner asks", text)

    def test_no_password_yet_says_so(self) -> None:
        with tempfile.TemporaryDirectory() as secrets:
            text = self.worker(secrets, "lisa@example.com").computer_text()
        self.assertIn("isn't readable yet", text)
        self.assertIn("You have no mailbox yet.", self.worker(secrets, None).computer_text())

    def test_what_the_agent_passes_to_its_own_tools_has_its_secrets_masked(self) -> None:
        args = masked_args({"text": "my password is Changed-by-me-42", "count": 2}, ["Changed-by-me-42"])
        self.assertEqual(args, {"text": "my password is [secret]", "count": 2})


if __name__ == "__main__":
    unittest.main()
