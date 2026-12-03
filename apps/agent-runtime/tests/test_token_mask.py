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


class ConnectArgsTest(unittest.TestCase):
    def test_a_token_to_connect_with_reaches_the_tool_and_nothing_else_does(self) -> None:
        from agent_runtime.inner import masked_args

        #-- a made-up token in Slack's shape (assembled, so it isn't a token in the source)
        token = "-".join(["xoxp", "1" * 12, "2" * 12, "3" * 12, "f" * 32])
        args = {"connector": "Slack", "credential": f" {token}", "note": f"connected with {token}"}
        passed = masked_args(args, ["mailbox-password-1"], ("credential", "env"))
        self.assertEqual(passed["credential"], f" {token}")
        self.assertEqual(passed["note"], "connected with [secret]")
        #-- without the exception (a result, a message), it is masked even when no secret is known yet
        self.assertEqual(masked_args({"text": token}, [])["text"], "[secret]")


if __name__ == "__main__":
    unittest.main()
