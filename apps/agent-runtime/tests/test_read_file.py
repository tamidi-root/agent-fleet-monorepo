"""read_file (tasks.py, knowledge_files.read_file): a received file is delivered to the working folder and read only
when the agent asks; converted once, a part at a time, never outside the folder."""

import os
import tempfile
import unittest
from unittest import mock

from agent_runtime import knowledge_files
from agent_runtime.knowledge import READ_PART
from agent_runtime.knowledge_files import Unreadable
from agent_runtime.tasks import TaskLoop


class ReadFileTest(unittest.TestCase):
    def setUp(self) -> None:
        knowledge_files._read.clear()
        self.root = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.root, "attachments"))
        self.tool = TaskLoop.__new__(TaskLoop).file_helper(self.root)

    def put(self, name: str, data: bytes) -> None:
        with open(os.path.join(self.root, name), "wb") as handle:
            handle.write(data)

    def test_a_document_is_converted_when_read_and_only_once(self) -> None:
        self.put("attachments/report.pdf", b"%PDF-1")
        with mock.patch.object(knowledge_files, "to_text", return_value="# Report") as convert:
            self.assertEqual(self.tool.run({"path": "attachments/report.pdf"}), "attachments/report.pdf:\n# Report")
            self.tool.run({"path": "attachments/report.pdf"})
        convert.assert_called_once()
        self.assertEqual((convert.call_args.args[0], convert.call_args.kwargs["seconds"]), ("report.pdf", knowledge_files.READ_SECONDS))

    def test_text_of_any_kind_is_read_as_it_is(self) -> None:
        self.put("attachments/spec.md", "# Traceability\nlot → batch".encode())
        self.put("attachments/data.json", b'{"lot": 1}')
        self.assertIn("lot → batch", self.tool.run({"path": "attachments/spec.md"}))
        self.assertIn('{"lot": 1}', self.tool.run({"path": "attachments/data.json"}))

    def test_a_long_file_comes_a_part_at_a_time(self) -> None:
        self.put("attachments/long.txt", ("a" * READ_PART + "b" * 10).encode())
        self.assertIn("(part 1 of 2)", self.tool.run({"path": "attachments/long.txt"}))
        self.assertTrue(self.tool.run({"path": "attachments/long.txt", "part": 2}).endswith("b" * 10))

    def test_an_unreadable_file_says_why(self) -> None:
        self.put("attachments/locked.pdf", b"%PDF-locked")
        self.put("attachments/blob.bin", b"\xff\xfe\x00\x81")
        with mock.patch.object(knowledge_files, "to_text", side_effect=Unreadable("PASSWORD_PROTECTED")):
            self.assertIn("wasn't read: it is password protected", self.tool.run({"path": "attachments/locked.pdf"}))
        self.assertIn("can't be read as text", self.tool.run({"path": "attachments/blob.bin"}))

    def test_nothing_outside_the_working_folder(self) -> None:
        for name in ("../../etc/passwd", "/etc/passwd", "attachments/missing.pdf", ""):
            self.assertIn("No file", self.tool.run({"path": name}))


if __name__ == "__main__":
    unittest.main()
