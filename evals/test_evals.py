"""Unittest wrapper for Hone's offline zero-API-key stdio MCP evaluation harness."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

EVALS_DIR = Path(__file__).resolve().parent
if str(EVALS_DIR) not in sys.path:
    sys.path.insert(0, str(EVALS_DIR))

from run_evals import run_evaluation_suite  # noqa: E402


class HoneOfflineEvalsTest(unittest.TestCase):
    def test_full_eval_dataset_passes(self) -> None:
        summary = run_evaluation_suite()
        self.assertGreaterEqual(summary.total, 25)
        self.assertTrue(
            summary.protocol_checks_passed,
            msg=f"Protocol/export checks failed: {summary.protocol_failures}",
        )
        failed_details = [
            f"{item.case_id}: {item.failures}" for item in summary.results if not item.passed
        ]
        self.assertEqual(
            summary.failed,
            0,
            msg=f"Expected 0 failed eval cases, got {summary.failed}: {failed_details}",
        )


if __name__ == "__main__":
    unittest.main()
