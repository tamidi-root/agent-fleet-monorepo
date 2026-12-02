import unittest

from agent_runtime.inner import masked


class TokenMaskTest(unittest.TestCase):
    """A token read off a page (Slack's OAuth page shows the agent's user token) never reaches what a run records, even
    before it is kept in the secret store."""

    def test_well_known_token_shapes_are_masked(self) -> None:
        page = "User OAuth Token xoxp-1234567890-0987654321-abcdefABCDEF and app xapp-1-A0123-456-abcdef0123 and ghp_" + "a" * 36
        self.assertEqual(masked(page, []), "User OAuth Token [secret] and app [secret] and [secret]")

    def test_known_secrets_and_ordinary_text(self) -> None:
        self.assertEqual(masked("password hunter22 at xoxp-short", ["hunter22"]), "password [secret] at xoxp-short")


if __name__ == "__main__":
    unittest.main()
