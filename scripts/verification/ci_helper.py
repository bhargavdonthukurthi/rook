"""GitHub Actions CI integration and report retrieval utilities."""
import shutil
import subprocess
import sys
from typing import Optional

from scripts.verification.sanitizer import sanitize_text


def check_gh_installed() -> bool:
    return shutil.which("gh") is not None


def fetch_ci_report(run_id: Optional[str] = None) -> int:
    if not check_gh_installed():
        print("Error: GitHub CLI ('gh') is not installed or not available in PATH.", file=sys.stderr)
        print("Please install 'gh' or authenticate with 'gh auth login' to retrieve CI reports.", file=sys.stderr)
        return 1

    try:
        if not run_id:
            print("[CI-REPORT] Fetching recent GitHub Actions runs...")
            list_res = subprocess.run(
                ["gh", "run", "list", "--limit", "5"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                check=True,
            )
            print(list_res.stdout)
            
            # Extract first run ID if available
            lines = [l for l in list_res.stdout.splitlines() if l.strip()]
            if not lines:
                print("No recent GitHub Actions runs found.")
                return 0
            # gh run list output format: STATUS TITLE WORKFLOW BRANCH EVENT ID ELAPSED AGE
            # The run ID is typically the 7th token or a number near the end
            # We can prompt or extract the latest run ID
            parts = lines[0].split()
            potential_ids = [p for p in parts if p.isdigit() and len(p) >= 7]
            if potential_ids:
                run_id = potential_ids[0]
                print(f"[CI-REPORT] Inspecting latest run: {run_id}...\n")
            else:
                print("Specify a run ID: scripts/verify.sh ci-report <run-id>")
                return 0

        # View run summary
        view_res = subprocess.run(
            ["gh", "run", "view", run_id],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        print(view_res.stdout)

        # View failed logs if failed
        print(f"[CI-REPORT] Retrieving failed logs for run {run_id}...")
        log_res = subprocess.run(
            ["gh", "run", "view", run_id, "--log-failed"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        
        if log_res.stdout:
            print("\n=== CI FAILURE DIAGNOSTICS (SANITIZED) ===")
            sanitized = sanitize_text(log_res.stdout)
            # Bound output to avoid terminal explosion
            log_lines = sanitized.splitlines()
            if len(log_lines) > 200:
                print("\n".join(log_lines[-200:]))
                print(f"\n... [Truncated for brevity. Full logs: gh run view {run_id} --log]")
            else:
                print(sanitized)
        else:
            print("No failed job logs recorded for this run.")

        return 0

    except subprocess.CalledProcessError as e:
        print(f"Error communicating with GitHub CLI: {e.stderr}", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"Failed to fetch CI report: {e}", file=sys.stderr)
        return 1
