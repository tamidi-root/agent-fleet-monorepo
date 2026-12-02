import os
import tempfile
import unittest
from unittest import mock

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


if __name__ == "__main__":
    unittest.main()
