"""Lightweight synthetic acceptance tests for the SoloHQ Developer Verification Framework."""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.verification.fingerprint import check_stale, get_git_info
from scripts.verification.models import Check, CheckResult, RunSummary, Status
from scripts.verification.parsers import (
    extract_failure_excerpts,
    parse_test_counts,
)
from scripts.verification.reporter import (
    generate_failures_markdown,
    generate_summary_markdown,
    load_latest_summary,
    write_run_artifacts,
)
from scripts.verification.runner import VerificationRunner, resolve_execution_order
from scripts.verification.sanitizer import sanitize_text
from scripts.sync_agent_rules import check_sync, sync_files


class VerificationFrameworkTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        self.repo_root = Path(self.temp_dir)
        self.run_dir = self.repo_root / ".verification" / "runs" / "test_run_001"
        self.run_dir.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_successful_execution_and_exit_code(self):
        c1 = Check(
            id="synth-ok",
            name="Synthetic Pass Check",
            command=["python3", "-c", "import sys; print('all fine'); sys.exit(0)"],
            working_dir=".",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="synthetic",
        )
        summary = runner.execute([c1])
        self.assertEqual(summary.overall_status, Status.PASSED)
        self.assertEqual(len(summary.results), 1)
        self.assertEqual(summary.results[0].status, Status.PASSED)
        self.assertEqual(summary.results[0].exit_code, 0)
        self.assertTrue(Path(summary.results[0].log_path).exists())

    def test_failed_execution_and_exit_code(self):
        c1 = Check(
            id="synth-fail",
            name="Synthetic Fail Check",
            command=["python3", "-c", "import sys; print('SyntaxError: unexpected token'); sys.exit(2)"],
            working_dir=".",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="synthetic",
        )
        summary = runner.execute([c1])
        self.assertEqual(summary.overall_status, Status.FAILED)
        self.assertEqual(summary.results[0].status, Status.FAILED)
        self.assertEqual(summary.results[0].exit_code, 2)
        self.assertTrue(any("SyntaxError" in line for line in summary.results[0].failure_summary))

    def test_dependency_blocking(self):
        cA = Check(
            id="check-A",
            name="Check A (Failing Prerequisite)",
            command=["python3", "-c", "import sys; sys.exit(1)"],
            working_dir=".",
        )
        cB = Check(
            id="check-B",
            name="Check B (Dependent on A)",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
            dependencies=["check-A"],
        )
        cC = Check(
            id="check-C",
            name="Check C (Independent)",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
        )

        all_checks = {"check-A": cA, "check-B": cB, "check-C": cC}
        ordered = resolve_execution_order([cB, cC], all_checks)
        self.assertEqual([c.id for c in ordered], ["check-A", "check-B", "check-C"])

        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="synthetic",
        )
        summary = runner.execute(ordered)
        
        self.assertEqual(summary.overall_status, Status.FAILED)
        result_map = {r.check_id: r.status for r in summary.results}
        self.assertEqual(result_map["check-A"], Status.FAILED)
        self.assertEqual(result_map["check-B"], Status.BLOCKED)
        self.assertEqual(result_map["check-C"], Status.PASSED)

    def test_failure_extraction(self):
        sample_cargo_output = """
Compiling rust_api v0.1.0 (/rook/rust_api)
error[E0308]: mismatched types
  --> src/main.rs:42:15
   |
42 |     let x: u32 = "invalid";
   |            ---   ^^^^^^^^^ expected `u32`, found `&str`

error: could not compile `rust_api` (bin "rust_api") due to 1 previous error
"""
        excerpts = extract_failure_excerpts("cargo-check", sample_cargo_output, max_lines=50)
        self.assertTrue(any("error[E0308]" in line for line in excerpts))
        self.assertTrue(any("expected `u32`, found `&str`" in line for line in excerpts))

        sample_vitest_output = """
FAIL src/features/quotes/quote-editor.test.tsx > renders quote lines
AssertionError: expected 'Draft' to equal 'Sent'
    at src/features/quotes/quote-editor.test.tsx:88:24
"""
        vitest_excerpts = extract_failure_excerpts("vitest", sample_vitest_output, max_lines=50)
        self.assertTrue(any("FAIL src/features" in line for line in vitest_excerpts))
        self.assertTrue(any("AssertionError:" in line for line in vitest_excerpts))

    def test_report_size_limits_and_truncation(self):
        long_log = "\n".join([f"error: issue line {i}" for i in range(150)])
        excerpts = extract_failure_excerpts("generic", long_log, max_lines=20)
        self.assertEqual(len(excerpts), 21)  # 20 lines + truncation warning
        self.assertIn("... [output truncated:", excerpts[-1])

    def test_comprehensive_secret_sanitization(self):
        raw = (
            "OpenAI Key: sk-proj-1234567890abcdef1234567890abcdef\n"
            "Gemini Key: AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q\n"
            "Resend Key: re_1234567890abcdef1234567890abcdef\n"
            "GitHub PAT: ghp_1234567890abcdef1234567890abcdef1234\n"
            "GitHub Fine-Grained: github_pat_11A2B3C4D5E6F7G8H9I0J_1234567890abcdefghijklmnopqrstuvwxyz1234567890abcdefghijklmnopqr\n"
            "Bearer token: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.doNotLeakThis\n"
            "Basic Auth: Basic dXNlcjpwYXNzd29yZDEyMw==\n"
            "Database URL: libsql://primary:super_secret_db_pass@turso.io\n"
            "Fernet Token: gAAAAABlM3N4O5P6Q7R8S9T0U1V2W3X4Y5Z6a7b8c9d0e1f2g3h4i5j6k7l8m9n0\n"
            "Sensitive URL: https://api.solohq.com/data?token=very_secret_query_param&key=api_key_query_val\n"
            "Sensitive Path: https://api.solohq.com/portal/abcdef1234567890abcdef1234567890\n"
            "Env Config: TURSO_AUTH_TOKEN=secret_turso_token_1234567890\n"
            "JWT Config: JWT_SECRET=super_secret_signing_key_32bytes_min\n"
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0...\n-----END RSA PRIVATE KEY-----\n"
        )
        sanitized = sanitize_text(raw)
        self.assertNotIn("sk-proj-1234567890abcdef1234567890abcdef", sanitized)
        self.assertNotIn("AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q", sanitized)
        self.assertNotIn("re_1234567890abcdef1234567890abcdef", sanitized)
        self.assertNotIn("ghp_1234567890abcdef1234567890abcdef1234", sanitized)
        self.assertNotIn("doNotLeakThis", sanitized)
        self.assertNotIn("super_secret_db_pass", sanitized)
        self.assertNotIn("very_secret_query_param", sanitized)
        self.assertNotIn("secret_turso_token_1234567890", sanitized)
        self.assertNotIn("super_secret_signing_key_32bytes_min", sanitized)
        self.assertNotIn("MIIEowIBAAKCAQEA0...", sanitized)
        self.assertIn("[REDACTED_OPENAI_KEY]", sanitized)
        self.assertIn("[REDACTED_GEMINI_KEY]", sanitized)
        self.assertIn("[REDACTED_RESEND_KEY]", sanitized)
        self.assertIn("[REDACTED_GITHUB_TOKEN]", sanitized)
        self.assertIn("[REDACTED_JWT]", sanitized)
        self.assertIn("[REDACTED_PASSWORD]", sanitized)
        self.assertIn("[REDACTED_PARAM]", sanitized)
        self.assertIn("[REDACTED_PRIVATE_KEY]", sanitized)

    def test_stale_result_detection(self):
        stored_git = {
            "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "short_commit": "aaaaaaaa",
            "fingerprint": "1111222233334444",
        }
        with patch("scripts.verification.fingerprint.get_git_info") as mock_git:
            # Same commit and fingerprint -> not stale
            mock_git.return_value = {
                "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "short_commit": "aaaaaaaa",
                "fingerprint": "1111222233334444",
                "is_dirty": False,
            }
            stale, _ = check_stale(self.repo_root, stored_git)
            self.assertFalse(stale)

            # Different commit -> stale
            mock_git.return_value = {
                "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                "short_commit": "bbbbbbbb",
                "fingerprint": "1111222233334444",
                "is_dirty": False,
            }
            stale, reason = check_stale(self.repo_root, stored_git)
            self.assertTrue(stale)
            self.assertIn("HEAD commit changed", reason)

            # Same commit, different fingerprint (dirty changes) -> stale
            mock_git.return_value = {
                "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "short_commit": "aaaaaaaa",
                "fingerprint": "9999888877776666",
                "is_dirty": True,
            }
            stale, reason = check_stale(self.repo_root, stored_git)
            self.assertTrue(stale)
            self.assertIn("modified", reason)

    def test_content_based_fingerprint_integrity(self):
        # Different content with identical diff stat/lines must produce different fingerprints
        with patch("scripts.verification.fingerprint.run_git_bytes") as mock_bytes, \
             patch("scripts.verification.fingerprint.run_git_str") as mock_str:
            mock_str.side_effect = lambda args, cwd: "main" if "branch" in args else ("11112222" if "rev-parse" in args else "")
            
            # Content version A
            mock_bytes.side_effect = lambda args, cwd: b"diff --git a/test.py b/test.py\n+value = 'version_A'\n"
            info_a = get_git_info(self.repo_root)

            # Content version B (same line count / diff stat, different content)
            mock_bytes.side_effect = lambda args, cwd: b"diff --git a/test.py b/test.py\n+value = 'version_B'\n"
            info_b = get_git_info(self.repo_root)

            self.assertNotEqual(info_a["fingerprint"], info_b["fingerprint"])

    def test_source_changes_during_verification_invalidate_evidence(self):
        c1 = Check(
            id="synth-check",
            name="Check During Mutation",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="quick",
        )
        # Mock get_git_info to return different fingerprints before and after run
        call_count = [0]
        def mock_fingerprint(repo_root):
            call_count[0] += 1
            return {
                "branch": "main",
                "commit": "12345678",
                "short_commit": "12345678",
                "is_dirty": False,
                "fingerprint": f"fingerprint_{call_count[0]}",
            }

        with patch("scripts.verification.runner.get_git_info", side_effect=mock_fingerprint):
            summary = runner.execute([c1])
            self.assertEqual(summary.overall_status, Status.FAILED)
            self.assertTrue(any(r.check_id == "integrity-verification" for r in summary.results))

    def test_partial_reruns_marked_partial(self):
        c1 = Check(
            id="synth-ok",
            name="Synthetic Pass Check",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="quick",  # Not "full", so is_partial = True
        )
        summary = runner.execute([c1])
        self.assertTrue(summary.is_partial)
        summary_md = generate_summary_markdown(summary, self.repo_root)
        self.assertIn("PARTIAL VERIFICATION", summary_md)

    def test_corrupt_or_empty_evidence_fails_safely(self):
        # Empty file
        empty_dir = self.repo_root / ".verification" / "runs" / "empty_run"
        empty_dir.mkdir(parents=True, exist_ok=True)
        (empty_dir / "results.json").write_text("")
        (self.repo_root / ".verification" / "latest_run_id").write_text("empty_run")
        self.assertIsNone(load_latest_summary(self.repo_root / ".verification"))

        # Malformed JSON
        corrupt_dir = self.repo_root / ".verification" / "runs" / "corrupt_run"
        corrupt_dir.mkdir(parents=True, exist_ok=True)
        (corrupt_dir / "results.json").write_text("{ unparseable json ...")
        (self.repo_root / ".verification" / "latest_run_id").write_text("corrupt_run")
        self.assertIsNone(load_latest_summary(self.repo_root / ".verification"))

    def test_artifacts_and_latest_pointer(self):
        summary = RunSummary(
            run_id="test_run_001",
            profile="quick",
            start_time="2026-12-19T00:00:00Z",
            end_time="2026-12-19T00:00:05Z",
            duration_seconds=5.0,
            git_info={"branch": "main", "commit": "1234567890", "short_commit": "12345678", "is_dirty": False, "fingerprint": "abc"},
            overall_status=Status.PASSED,
            is_partial=True,
            results=[
                CheckResult(
                    check_id="chk1",
                    name="Check 1",
                    command=["echo", "1"],
                    working_dir=".",
                    status=Status.PASSED,
                    exit_code=0,
                    start_time="2026-12-19T00:00:00Z",
                    end_time="2026-12-19T00:00:01Z",
                    duration_seconds=1.0,
                    log_path=str(self.run_dir / "logs" / "chk1.log"),
                )
            ],
        )
        write_run_artifacts(summary, self.run_dir, self.repo_root)

        self.assertTrue((self.run_dir / "results.json").exists())
        self.assertTrue((self.run_dir / "summary.md").exists())
        self.assertTrue((self.run_dir / "failures.md").exists())

        loaded = load_latest_summary(self.repo_root / ".verification")
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded.run_id, "test_run_001")
        self.assertEqual(loaded.overall_status, Status.PASSED)
        self.assertTrue(loaded.is_partial)

    def test_failed_check_rerun_logic(self):
        run_dir = self.repo_root / ".verification" / "runs" / "run_prev"
        run_dir.mkdir(parents=True, exist_ok=True)
        summary = RunSummary(
            run_id="run_prev",
            profile="quick",
            start_time="2026-12-19T00:00:00Z",
            end_time="2026-12-19T00:00:05Z",
            duration_seconds=5.0,
            git_info={"branch": "main", "commit": "123", "short_commit": "123", "is_dirty": False, "fingerprint": "abc"},
            overall_status=Status.FAILED,
            is_partial=True,
            results=[
                CheckResult(
                    check_id="check-pass",
                    name="Pass",
                    command=["echo", "1"],
                    working_dir=".",
                    status=Status.PASSED,
                    exit_code=0,
                    start_time="2026-12-19T00:00:00Z",
                    end_time="2026-12-19T00:00:01Z",
                    duration_seconds=1.0,
                ),
                CheckResult(
                    check_id="check-fail",
                    name="Fail",
                    command=["echo", "2"],
                    working_dir=".",
                    status=Status.FAILED,
                    exit_code=1,
                    start_time="2026-12-19T00:00:01Z",
                    end_time="2026-12-19T00:00:02Z",
                    duration_seconds=1.0,
                ),
                CheckResult(
                    check_id="check-blocked",
                    name="Blocked",
                    command=["echo", "3"],
                    working_dir=".",
                    status=Status.BLOCKED,
                    exit_code=None,
                    start_time="2026-12-19T00:00:02Z",
                    end_time="2026-12-19T00:00:02Z",
                    duration_seconds=0.0,
                ),
            ],
        )
        write_run_artifacts(summary, run_dir, self.repo_root)

        loaded = load_latest_summary(self.repo_root / ".verification")
        self.assertIsNotNone(loaded)
        failed_or_blocked = [r.check_id for r in loaded.results if r.status in (Status.FAILED, Status.BLOCKED, Status.INTERRUPTED)]
        self.assertEqual(failed_or_blocked, ["check-fail", "check-blocked"])

    def test_targeted_test_zero_matches_fails(self):
        c_targeted = Check(
            id="targeted-rust",
            name="Targeted Non-matching Test",
            command=["python3", "-c", "import sys; print('running 0 tests\\n\\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out'); sys.exit(0)"],
            working_dir=".",
            parser="cargo-test",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="targeted-rust",
        )
        summary = runner.execute([c_targeted])
        self.assertEqual(summary.overall_status, Status.FAILED)
        self.assertTrue(any("matched 0 tests" in line for line in summary.results[0].failure_summary))

    def test_targeted_test_multi_binary_aggregation(self):
        # Multi-binary scenario: binary 1 has 0 matches, but binary 2 matches 1 test.
        # Must aggregate across binaries and SUCCEED.
        multi_binary_output = (
            "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n"
            "running 1 test\ntest my_target_test ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n"
        )
        c_targeted = Check(
            id="targeted-rust",
            name="Targeted Matching Multi-Binary Test",
            command=["python3", "-c", f"import sys; print({repr(multi_binary_output)}); sys.exit(0)"],
            working_dir=".",
            parser="cargo-test",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="targeted-rust",
        )
        summary = runner.execute([c_targeted])
        self.assertEqual(summary.overall_status, Status.PASSED)
        self.assertEqual(summary.results[0].test_counts.get("passed"), 1)

    def test_interrupted_execution(self):
        from scripts.verification.runner import _signal_handler
        c1 = Check(
            id="synth-interrupted",
            name="Simulated Interrupted Check",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
        )
        c2 = Check(
            id="synth-pending",
            name="Simulated Pending Check",
            command=["python3", "-c", "import sys; sys.exit(0)"],
            working_dir=".",
        )
        runner = VerificationRunner(
            repo_root=self.repo_root,
            run_dir=self.run_dir,
            run_id="test_run_001",
            profile="synthetic",
        )
        
        original_run_single = runner._run_single_check
        def run_single_with_signal(chk):
            _signal_handler(2, None)
            return original_run_single(chk)

        with patch.object(runner, "_run_single_check", side_effect=run_single_with_signal):
            summary = runner.execute([c1, c2])
            self.assertEqual(summary.overall_status, Status.INTERRUPTED)
            self.assertEqual(summary.results[0].status, Status.INTERRUPTED)
            self.assertEqual(summary.results[1].status, Status.INTERRUPTED)

    def test_policy_drift_and_duplicate_detection(self):
        self.assertEqual(check_sync(), 0)

        # 1. Missing block
        test_file = self.repo_root / "AGENTS.md"
        test_file.write_text("# Corrupted Content without managed block\n")
        with patch("scripts.sync_agent_rules.REPO_ROOT", self.repo_root):
            self.assertEqual(check_sync(), 1)

        # 2. Duplicate managed block
        from scripts.sync_agent_rules import MANAGED_CONTENT
        test_file.write_text(f"# Header\n\n{MANAGED_CONTENT}\n\n{MANAGED_CONTENT}\n")
        with patch("scripts.sync_agent_rules.REPO_ROOT", self.repo_root):
            self.assertEqual(check_sync(), 1)


if __name__ == "__main__":
    unittest.main()
