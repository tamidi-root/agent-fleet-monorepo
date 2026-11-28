import unittest

from agent_runtime.main import main


class MainTest(unittest.TestCase):
    def test_main_runs(self) -> None:
        main()


if __name__ == "__main__":
    unittest.main()
