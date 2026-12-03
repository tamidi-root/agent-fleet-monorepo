import os
import tempfile
import unittest
from unittest import mock

from agent_runtime import inner
from agent_runtime.inner import browser_profile


class BrowserProfileTest(unittest.TestCase):
    """The agent's browser keeps its profile in its state, so a site it signed in to (Slack, its webmail) stays signed in."""

    def test_the_profile_lives_in_the_state_and_outlives_a_run(self) -> None:
        with tempfile.TemporaryDirectory() as state, mock.patch.dict(os.environ, {"FLEET_STATE": state}):
            profile = browser_profile()
            self.assertEqual(profile, os.path.join(state, "browser"))
            with open(os.path.join(profile, "Cookies"), "w") as cookies:
                cookies.write("signed in")
            self.assertEqual(browser_profile(), profile)
            self.assertTrue(os.path.exists(os.path.join(profile, "Cookies")))
            #-- browser-use copies a profile whose path says chrome or tmp: this one must not
            self.assertNotIn("chrome", profile.split(state)[1].lower())

    def test_a_stale_lock_from_a_browser_that_did_not_close_is_cleared(self) -> None:
        with tempfile.TemporaryDirectory() as state, mock.patch.dict(os.environ, {"FLEET_STATE": state}):
            profile = os.path.join(state, "browser")
            os.makedirs(profile)
            os.symlink("old-container-123", os.path.join(profile, "SingletonLock"))
            browser_profile()
            self.assertFalse(os.path.lexists(os.path.join(profile, "SingletonLock")))

    def test_no_state_no_kept_profile(self) -> None:
        with mock.patch.dict(os.environ, {"FLEET_STATE": "/nonexistent-state"}):
            self.assertIsNone(browser_profile())


class UserAgentTest(unittest.TestCase):
    """Headless Chrome says HeadlessChrome in its user agent, and Slack refuses it a sign-in: the agent's browser says Chrome."""

    def setUp(self) -> None:
        inner._user_agent = None

    def tearDown(self) -> None:
        inner._user_agent = None

    def test_the_browser_introduces_itself_as_chrome_of_its_version(self) -> None:
        version = mock.Mock(stdout="Chromium 156.0.7581.104 built on Debian GNU/Linux 13 (trixie)\n")
        with mock.patch("openhands.tools.browser_use.impl.BrowserToolExecutor.check_chromium_available", return_value="/usr/bin/chromium"), \
                mock.patch.object(inner.subprocess, "run", return_value=version):
            agent = inner.browser_user_agent()
        self.assertEqual(agent, "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36")
        self.assertNotIn("Headless", agent)

    def test_no_browser_no_override(self) -> None:
        with mock.patch("openhands.tools.browser_use.impl.BrowserToolExecutor.check_chromium_available", return_value=None):
            self.assertIsNone(inner.browser_user_agent())


if __name__ == "__main__":
    unittest.main()
