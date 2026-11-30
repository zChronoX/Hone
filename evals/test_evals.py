"""Unittest wrapper for Hone's offline zero-API-key stdio MCP evaluation harness."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock

EVALS_DIR = Path(__file__).resolve().parent
if str(EVALS_DIR) not in sys.path:
    sys.path.insert(0, str(EVALS_DIR))

from run_evals import evaluate_single_case, run_evaluation_suite  # noqa: E402


class HoneOfflineEvalsTest(unittest.TestCase):
    def test_full_eval_dataset_passes(self) -> None:
        summary = run_evaluation_suite()
        self.assertGreaterEqual(summary.total, 37)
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

    def test_min_questions_and_required_ids_fail_when_questions_skipped(self) -> None:
        fake_client = MagicMock()
        fake_client.elicitation_requests = []
        fake_client.request.return_value = {
            "content": [
                {
                    "type": "text",
                    "text": "\n".join(
                        [
                            "# Hone Refined Specification",
                            "## 1. Objective & Detected Context",
                            "- **Selected Domain Pack:** General (`general-catchall`, routed via `fallback`)",
                            "## 2. Hard Constraints",
                            "## 3. Decisions & Accepted Trade-offs",
                            "## 4. Intentional Freedom Spaces",
                            "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
                            "- [ ] Checked",
                        ]
                    ),
                }
            ]
        }

        case = {
            "id": "synthetic-skip-check",
            "category": "regression",
            "prompt": "Write a clean onboarding guide",
            "mode": "quick",
            "fixture": "empty",
            "interaction": "fallback",
            "expected_primary_domain": "general-catchall",
            "min_questions": 2,
            "max_questions": 4,
            "required_question_ids": ["constraint_posture"],
        }

        res = evaluate_single_case(
            case,
            {"empty": EVALS_DIR},
            fake_client,
            fake_client,
        )
        self.assertFalse(res.passed)
        self.assertFalse(res.budget_ok)
        self.assertFalse(res.context_ok)
        self.assertTrue(any("min_questions" in msg for msg in res.failures))
        self.assertTrue(any("constraint_posture" in msg for msg in res.failures))


if __name__ == "__main__":
    unittest.main()
