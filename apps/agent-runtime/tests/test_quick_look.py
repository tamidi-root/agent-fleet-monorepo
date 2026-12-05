import unittest
from unittest import mock

from agent_runtime.llm import Provider


class JsonRoomTest(unittest.TestCase):
    def test_a_reply_cut_before_it_starts_gets_more_room(self) -> None:
        from agent_runtime import llm

        replies = iter([llm.Reply(text="", model="m", stop="max_tokens", usage={"output_tokens": 1024}), llm.Reply(text='{"action": "task"}', model="m", stop="end_turn")])
        with mock.patch.object(llm, "complete", side_effect=lambda *a, **k: next(replies)) as asked:
            decided, _ = llm.complete_json(Provider("ANTHROPIC", ["m"]), "m", "s", "q", max_tokens=200)
        self.assertEqual(decided, {"action": "task"})
        self.assertEqual([call.kwargs["max_tokens"] for call in asked.call_args_list], [1024, 4096])


class CutOffTest(unittest.TestCase):
    def test_an_answer_that_ran_out_of_room_is_written_again_whole(self) -> None:
        from agent_runtime import llm

        replies = iter([llm.Reply(text="What I need from you, either of these:\n- **", model="m", cost_usd=0.01, stop="max_tokens"),
                        llm.Reply(text="What I need from you, either of these:\n- **A token** …", model="m", cost_usd=0.02, stop="end_turn")])
        with mock.patch.object(llm, "_complete_once", side_effect=lambda *a: next(replies)) as asked:
            reply = llm.complete(Provider("ANTHROPIC", ["m"]), "m", "s", [], "q", max_tokens=700)
        self.assertTrue(reply.text.endswith("**A token** …"))
        self.assertEqual([call.args[6] for call in asked.call_args_list], [700, 2800])
        self.assertAlmostEqual(reply.cost_usd, 0.03)


if __name__ == "__main__":
    unittest.main()
