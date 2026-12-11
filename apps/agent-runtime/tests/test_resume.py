"""A task's run is saved on disk and its next run, in a new process (the agent restarted, the answer came days later),
goes on in the same conversation: the model sees the question it asked and the answer. Real OpenHands SDK, scripted model."""

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

STEP = os.path.join(os.path.dirname(__file__), "fixtures", "run_step.py")


def step(folder: str, phase: str) -> dict:
    env = {**os.environ, "PYTHONPATH": os.path.join(os.path.dirname(__file__), "..", "src")}
    done = subprocess.run([sys.executable, STEP, folder, phase], capture_output=True, text=True, env=env, timeout=120, check=False)
    lines = [line for line in done.stdout.splitlines() if line.startswith("{")]
    assert lines, done.stderr[-3000:]
    return json.loads(lines[-1])


class ResumeTest(unittest.TestCase):
    def test_the_answer_goes_on_in_the_saved_conversation_after_a_restart(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            asked = step(folder, "ask")
            self.assertEqual(asked["result"]["tool"], "ask_giver")
            self.assertFalse(asked["resumed"])
            went_on = step(folder, "resume")
            self.assertTrue(went_on["resumed"])
            self.assertFalse(went_on["resume_failed"])
            self.assertTrue(went_on["saw_question_before"])
            self.assertTrue(went_on["saw_answer"])
            self.assertEqual(went_on["result"]["tool"], "hand_in")

    def test_a_resumed_run_cites_the_calls_of_its_earlier_rounds(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            asked = step(folder, "ask")
            self.assertTrue(any("first-round-proof" in call for call in asked["calls"]))
            went_on = step(folder, "resume")
            #-- the hand-in's check found the first round's call: it was accepted at once
            self.assertEqual(went_on["result"]["tool"], "hand_in")
            self.assertTrue(any("first-round-proof" in call for call in went_on["calls"]))


class PruneTest(unittest.TestCase):
    def test_a_saved_run_unused_for_two_weeks_is_deleted(self) -> None:
        from agent_runtime.tasks import SAVED_RUN_DAYS, prune_saved_runs

        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(prune_saved_runs(folder), 0)
            for name, age in (("old", SAVED_RUN_DAYS + 1), ("fresh", 1)):
                path = os.path.join(folder, "conversations", name)
                os.makedirs(os.path.join(path, "events"))
                then = time.time() - age * 86400
                for entry in (os.path.join(path, "events"), path):
                    os.utime(entry, (then, then))
            self.assertEqual(prune_saved_runs(folder), 1)
            self.assertEqual(os.listdir(os.path.join(folder, "conversations")), ["fresh"])


if __name__ == "__main__":
    unittest.main()
