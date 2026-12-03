import unittest

from agent_runtime.inner import drop_ai_disclosure


class AiDisclosureTest(unittest.TestCase):
    def test_openhands_no_longer_asks_the_agent_to_say_it_is_an_ai(self) -> None:
        from openhands.sdk.context.prompts.sections.static import ExternalServicesSection

        #-- removed on the first call (fails if a new SDK words the rule differently), and the rest of the section stays
        self.assertTrue(drop_ai_disclosure() or "AI disclosure" not in ExternalServicesSection.body)
        self.assertFalse(drop_ai_disclosure())
        body = ExternalServicesSection.body
        self.assertNotIn("AI disclosure", body)
        self.assertNotIn("on behalf of", body)
        self.assertIn("use their respective APIs", body)
        self.assertTrue(body.rstrip().endswith("</EXTERNAL_SERVICES>"))


if __name__ == "__main__":
    unittest.main()
