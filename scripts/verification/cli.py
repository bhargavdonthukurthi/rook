"""Command-line entry point for developer verification framework."""
import argparse
import datetime
import os
import sys
import uuid
from pathlib import Path

# Ensure repo root is on sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.verification.ci_helper import fetch_ci_report
from scripts.verification.fingerprint import check_stale
from scripts.verification.models import Check, Status
from scripts.verification.registry import (
    CHECKS,
    PROFILES,
    create_targeted_frontend_check,
    create_targeted_rust_check,
    get_check_by_id,
    get_checks_for_profile,
)
from scripts.verification.reporter import (
    generate_failures_markdown,
    generate_summary_markdown,
    load_latest_summary,
    write_run_artifacts,
)
from scripts.verification.runner import VerificationRunner, resolve_execution_order

VERIFICATION_ROOT = REPO_ROOT / ".verification"


def show_help():
    print("""SoloHQ Developer Verification Framework

Usage:
  scripts/verify.sh <profile|command> [options]

Standard Profiles:
  quick       Lightweight quality & compilation gates (~30s)
              (policy-sync, deployment-selection, version-bump, rust-fmt, rust-check, frontend-lint, benchmarks, cors)
  backend     Rust regression suite (deployment-selection, cargo check, cargo test)
  frontend    Frontend regression suite (eslint, benchmarks, cors, vitest, build, storybook)
  security    Security, authentication, tenancy matrix & compliance tests
  migration   Database schema initialization and migration checks
  email       Email experience acceptance flow
  browser     Playwright browser E2E suites & quotation/email acceptance flows
  full        Comprehensive quality and regression verification
  failed      Rerun only the checks that failed or were blocked in the latest run

Utility Commands:
  report      Display the compact report and status of the latest verification run
  ci-report   Retrieve and summarize recent GitHub Actions verification runs (via 'gh')
  help        Show this help documentation

Targeted Test Execution:
  scripts/verify.sh --rust <filter>       Run targeted cargo test in rust_api
  scripts/verify.sh --frontend <pattern>  Run targeted Vitest test in frontend
  scripts/verify.sh --check <check-id>    Run a single check by its registry ID

Flags:
  --dry-run               Preview execution plan and check order without executing
  --verbose               Stream raw check output to console in real time
  --max-lines <num>       Maximum failure lines to excerpt in reports (default: 100)
  --synthetic             Run lightweight synthetic test checks (for acceptance verification)

Artifacts:
  Stored under .verification/runs/<run-id>/
  Latest symlink: .verification/latest/
""")


def cmd_report() -> int:
    summary = load_latest_summary(VERIFICATION_ROOT)
    if not summary:
        print("No verification run history found under .verification/.")
        print("Run 'scripts/verify.sh quick' to execute verification.")
        return 0

    print(generate_summary_markdown(summary, REPO_ROOT))
    if summary.overall_status != Status.PASSED:
        print(generate_failures_markdown(summary))
    return 0 if summary.overall_status == Status.PASSED else 1


def main() -> int:
    parser = argparse.ArgumentParser(
        description="SoloHQ Developer Verification Framework",
        add_help=False,
    )
    parser.add_argument(
        "command",
        nargs="?",
        default="quick",
        help="Profile or command: quick, backend, frontend, security, migration, email, browser, full, failed, report, ci-report, help",
    )
    parser.add_argument("extra_args", nargs="*", help="Extra arguments passed to targeted check or command")
    parser.add_argument("--rust", nargs="+", help="Run targeted Rust test with filter arguments")
    parser.add_argument("--frontend", nargs="+", help="Run targeted frontend test with filter arguments")
    parser.add_argument("--check", help="Run single specific check by ID")
    parser.add_argument("--dry-run", action="store_true", help="Print execution order without running")
    parser.add_argument("--verbose", action="store_true", help="Stream full logs to console")
    parser.add_argument("--max-lines", type=int, default=100, help="Max failure lines per check excerpt")
    parser.add_argument("--synthetic", action="store_true", help="Use lightweight synthetic test checks")

    args = parser.parse_args()

    command = args.command.lower()

    if command in ("help", "-h", "--help"):
        show_help()
        return 0

    if command == "report":
        return cmd_report()

    if command == "ci-report":
        run_id = args.extra_args[0] if args.extra_args else None
        return fetch_ci_report(run_id)

    # Determine checks to run
    selected_checks: list[Check] = []
    profile_name = command

    if args.synthetic:
        # Lightweight synthetic checks for acceptance testing
        profile_name = "synthetic"
        c1 = Check(
            id="synth-prep",
            name="Synthetic Preparation Check",
            command=["python3", "-c", "import sys; print('Synthetic prep ok'); sys.exit(0)"],
            working_dir=".",
            profiles={"synthetic"},
        )
        c2 = Check(
            id="synth-main",
            name="Synthetic Main Check",
            command=["python3", "-c", "import sys; print('Synthetic main ok'); sys.exit(0)"],
            working_dir=".",
            dependencies=["synth-prep"],
            profiles={"synthetic"},
        )
        selected_checks = [c1, c2]

    elif args.rust:
        profile_name = "targeted-rust"
        selected_checks = [create_targeted_rust_check(args.rust)]

    elif args.frontend:
        profile_name = "targeted-frontend"
        selected_checks = [create_targeted_frontend_check(args.frontend)]

    elif args.check:
        chk = get_check_by_id(args.check)
        if not chk:
            print(f"Error: Unknown check ID '{args.check}'. Available checks: {', '.join(CHECKS.keys())}", file=sys.stderr)
            return 1
        profile_name = f"check-{args.check}"
        selected_checks = [chk]

    elif command == "failed":
        latest = load_latest_summary(VERIFICATION_ROOT)
        if not latest:
            print("Error: No previous verification run found to rerun failed checks.", file=sys.stderr)
            return 1
        failed_ids = [r.check_id for r in latest.results if r.status in (Status.FAILED, Status.BLOCKED, Status.INTERRUPTED)]
        if not failed_ids:
            print(f"All checks passed in latest run '{latest.run_id}'. Nothing to rerun.")
            return 0
        profile_name = f"failed-rerun-{latest.run_id[:8]}"
        print(f"[VERIFY] Rerunning {len(failed_ids)} previously failed/blocked check(s): {', '.join(failed_ids)}")
        for fid in failed_ids:
            chk = get_check_by_id(fid)
            if chk:
                selected_checks.append(chk)
            else:
                print(f"Warning: Check '{fid}' is no longer in registry; skipping.", file=sys.stderr)

    else:
        if command not in PROFILES:
            print(f"Error: Unknown profile or command '{command}'.", file=sys.stderr)
            print(f"Supported profiles: {', '.join(PROFILES.keys())}", file=sys.stderr)
            print("Run 'scripts/verify.sh help' for usage.", file=sys.stderr)
            return 1
        selected_checks = get_checks_for_profile(command)

    if not selected_checks:
        print("No checks selected for execution.", file=sys.stderr)
        return 1

    # Resolve dependencies and deduplicate
    try:
        ordered_checks = resolve_execution_order(selected_checks, CHECKS)
    except Exception as e:
        print(f"Error resolving check dependencies: {e}", file=sys.stderr)
        return 1

    # Setup run ID and directories
    timestamp_prefix = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    short_uuid = uuid.uuid4().hex[:8]
    run_id = f"{timestamp_prefix}_{short_uuid}"
    run_dir = VERIFICATION_ROOT / "runs" / run_id

    print(f"=== SoloHQ Verification Session: {profile_name.upper()} ===")
    print(f"Run ID: {run_id}")
    print(f"Checks to execute ({len(ordered_checks)}): {', '.join(c.id for c in ordered_checks)}\n")

    runner = VerificationRunner(
        repo_root=REPO_ROOT,
        run_dir=run_dir,
        run_id=run_id,
        profile=profile_name,
        dry_run=args.dry_run,
        verbose=args.verbose,
        max_failure_lines=args.max_lines,
    )

    summary = runner.execute(ordered_checks)

    # Persist artifacts unless dry-run
    if not args.dry_run:
        write_run_artifacts(summary, run_dir, REPO_ROOT)
        print(f"\n[ARTIFACTS] Written to: {run_dir.relative_to(REPO_ROOT)}")
        print(f"[SUMMARY]   {run_dir / 'summary.md'}")
        if summary.overall_status != Status.PASSED:
            print(f"[FAILURES]  {run_dir / 'failures.md'}")

    print(f"\n=== OVERALL STATUS: {summary.overall_status.value.upper()} (Duration: {summary.duration_seconds:.2f}s) ===")
    
    return 0 if summary.overall_status in (Status.PASSED, Status.SKIPPED) else 1


if __name__ == "__main__":
    sys.exit(main())
