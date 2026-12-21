import unittest

import validate


class ValidateMetricsTests(unittest.TestCase):
    def test_peak_inflight_excludes_baseline_congestion(self):
        records = [
            # Baseline spike that finishes before migration starts at t=10.
            {"kind": "write", "scheduled": 1.0, "ended": 5.0, "error": None},
            {"kind": "write", "scheduled": 1.1, "ended": 5.0, "error": None},
            {"kind": "write", "scheduled": 1.2, "ended": 5.0, "error": None},
            {"kind": "write", "scheduled": 1.3, "ended": 5.0, "error": None},
            # Only two writes overlap inside the migration window [10, 14].
            {"kind": "write", "scheduled": 10.5, "ended": 13.0, "error": None},
            {"kind": "write", "scheduled": 11.0, "ended": 13.5, "error": None},
            # Post-migration spike after window_end=14.
            {"kind": "write", "scheduled": 15.0, "ended": 18.0, "error": None},
            {"kind": "write", "scheduled": 15.1, "ended": 18.0, "error": None},
            {"kind": "write", "scheduled": 15.2, "ended": 18.0, "error": None},
        ]
        self.assertEqual(validate.peak_inflight(records, "write", 10.0, 14.0), 2)

    def test_summarize_counts_completed_during_migration(self):
        records = [
            {"kind": "write", "scheduled": 2.0, "ended": 2.1, "error": None},
            {"kind": "write", "scheduled": 10.0, "ended": 10.2, "error": None},
            {"kind": "write", "scheduled": 11.0, "ended": 14.0, "error": None},
            {"kind": "write", "scheduled": 12.0, "ended": 14.5, "error": None},
            {"kind": "read", "scheduled": 10.5, "ended": 10.6, "error": None},
        ]
        summary = validate.summarize(records, 10.0, 14.0, "write")
        self.assertEqual(summary["scheduled_during_migration"], 3)
        self.assertEqual(summary["completed_during_migration"], 2)
        self.assertEqual(summary["errors"], 0)

    def test_is_local_dsn(self):
        self.assertTrue(
            validate.is_local_dsn("postgresql://user:pass@localhost:5432/db")
        )
        self.assertTrue(
            validate.is_local_dsn("postgresql://user:pass@127.0.0.1:54329/db")
        )
        self.assertTrue(
            validate.is_local_dsn("postgresql://user:pass@[::1]:5432/db")
        )
        self.assertTrue(
            validate.is_local_dsn("postgresql:///db?host=/var/run/postgresql")
        )
        self.assertFalse(
            validate.is_local_dsn("postgresql://user:pass@db.example.com:5432/prod")
        )
        self.assertFalse(
            validate.is_local_dsn(
                "postgresql://user:pass@db.example.com:5432/prod?host=/var/run/postgresql"
            )
        )


if __name__ == "__main__":
    unittest.main()
