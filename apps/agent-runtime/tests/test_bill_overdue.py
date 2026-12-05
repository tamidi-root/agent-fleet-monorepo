import io
import json
import unittest
import urllib.error
from unittest import mock

from agent_runtime import platform


def refused(status: int, name: str) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("http://api/x", status, name, {}, io.BytesIO(json.dumps({"name": name, "message": "m"}).encode()))  # type: ignore[arg-type]


class BillOverdueTest(unittest.TestCase):
    """An overdue bill: the platform refuses the agent's work (402 BILL_OVERDUE) and the agent pauses, then asks again."""

    def setUp(self) -> None:
        self.platform = platform.Platform("http://api", mock.Mock(session=lambda: {"token": "t", "expiresAt": 9e15}))

    def test_an_overdue_bill_pauses_the_agent(self) -> None:
        with mock.patch("urllib.request.urlopen", side_effect=refused(402, "BILL_OVERDUE")):
            with self.assertRaises(platform.BillOverdue):
                self.platform.call("GET", "/agent-runtime/config")
        self.assertAlmostEqual(self.platform.paused(), platform.BILL_OVERDUE_RETRY_S, delta=2)

    def test_other_refusals_dont(self) -> None:
        with mock.patch("urllib.request.urlopen", side_effect=refused(422, "BAD_USER_INPUT")):
            with self.assertRaises(platform.PlatformError) as caught:
                self.platform.call("GET", "/agent-runtime/config")
        self.assertNotIsInstance(caught.exception, platform.BillOverdue)
        self.assertEqual(self.platform.paused(), 0)


if __name__ == "__main__":
    unittest.main()
