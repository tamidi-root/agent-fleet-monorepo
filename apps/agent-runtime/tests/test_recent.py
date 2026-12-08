import os
import tempfile
import unittest

from agent_runtime.learning import remember
from agent_runtime.memory import ANY_PROJECT, Memory


class RecentTest(unittest.TestCase):
    """The hot layer: the last days' events on every channel, searched by pattern and filters, without a model."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "memory.db")
        self.memory = Memory(self.path)
        self.memory.digest("lark:oc_1:om_1", "user", "Can we ship the stock report Friday?", sender="Hanny <hanny@kmc.vn>", receiver="Steve", project="p1")
        self.memory.digest("slack:C1:1.0", "user", "The myshop checkout is slow", sender="Mai <mai@shop.vn>", receiver="Steve", project="p2")
        self.memory.digest("console:pm", "user", "Prioritise the stock report", sender="the owner", receiver="Steve", private=True)
        self.memory.digest("task:t1", "assistant", "I gave Peter a task on reports in prochain", sender="Steve", receiver="Peter", project="p1", kind="gave", ref="task t1")

    def test_one_person_across_channels_newest_first(self) -> None:
        self.memory.digest("slack:C9:2.0", "user", "Any news on Friday?", sender="Hanny <hanny@kmc.vn>", receiver="Steve", project="p1")
        events = self.memory.recent(who="hanny@kmc.vn")
        self.assertEqual([event["channel"] for event in events], ["slack", "lark"])

    def test_pattern_project_channel_and_kind_filter(self) -> None:
        self.assertEqual(len(self.memory.recent("stock\\s+report", private=True)), 2)
        self.assertEqual(len(self.memory.recent("stock report")), 1)  # the owner's 1:1 is private
        self.assertEqual([e["sender"] for e in self.memory.recent(project="p1")], ["Steve", "Hanny <hanny@kmc.vn>"])
        self.assertEqual(self.memory.recent(kind="gave")[0]["ref"], "task t1")
        self.assertEqual(self.memory.recent(channel="slack")[0]["sender"], "Mai <mai@shop.vn>")
        #-- a bad pattern is taken as plain text
        self.assertEqual(self.memory.recent("checkout is slow (")[0:1], [])

    def test_the_layer_comes_back_after_a_restart_and_renders_short(self) -> None:
        again = Memory(self.path)
        events = again.recent(who="peter", project=ANY_PROJECT)
        self.assertEqual(len(events), 1)
        self.assertRegex(again.render_recent(events), r"^- \d\d-\d\d \d\d:\d\d UTC task gave: Steve → Peter: I gave Peter .* \(task t1\)$")

    def test_times_are_in_the_readers_zone_when_it_is_known(self) -> None:
        event = {"at": 1796705700000, "sender": "Nathan", "receiver": "Lisa", "role": "user", "text": "Hi", "channel": "talk", "kind": "message", "ref": ""}
        self.assertTrue(Memory.render_recent([event]).startswith("- 12-08 04:55 UTC talk:"))
        self.assertTrue(Memory.render_recent([event], zone="Asia/Ho_Chi_Minh").startswith("- 12-08 11:55 +07 talk:"))
        #-- a zone that isn't one: UTC, labelled
        self.assertTrue(Memory.render_recent([event], zone="Mars/Base").startswith("- 12-08 04:55 UTC talk:"))

    def test_entries_remember_who_they_were_learned_from(self) -> None:
        found = {"nodes": [{"type": "decision", "title": "Stock report ships Friday", "summary": "Agreed with Hanny"}]}
        remember(self.memory, found, "chat", "p1", said_by="Hanny <hanny@kmc.vn>", said_to="Steve")
        self.assertEqual([n.title for n in self.memory.search("stock report", said_by="hanny")], ["Stock report ships Friday"])
        self.assertEqual(self.memory.search("stock report", said_by="mai"), [])


if __name__ == "__main__":
    unittest.main()
