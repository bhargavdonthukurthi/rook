"""Execution engine for developer verification framework."""
import datetime
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Set

from scripts.verification.fingerprint import get_git_info
from scripts.verification.models import Check, CheckResult, RunSummary, Status
from scripts.verification.parsers import extract_failure_excerpts, parse_test_counts
from scripts.verification.sanitizer import sanitize_text

# Global tracker for clean interruption handling
_CURRENT_PROCESS: Optional[subprocess.Popen] = None
_INTERRUPTED: bool = False


def _signal_handler(signum, frame):
    global _INTERRUPTED, _CURRENT_PROCESS
    _INTERRUPTED = True
    print("\n[VERIFY] Received interrupt signal. Terminating child processes cleanly...", file=sys.stderr)
    if _CURRENT_PROCESS and _CURRENT_PROCESS.poll() is None:
        try:
            # Kill process group if possible
            if hasattr(os, "killpg"):
                os.killpg(os.getpgid(_CURRENT_PROCESS.pid), signal.SIGTERM)
            else:
                _CURRENT_PROCESS.terminate()
        except Exception:
            pass


def resolve_execution_order(checks: List[Check], all_known_checks: Dict[str, Check]) -> List[Check]:
    """Ensures prerequisites are present, deduplicates checks, and sorts in topological order."""
    resolved_ids: Set[str] = set()
    ordered: List[Check] = []
    
    # Helper recursive function
    def add_check(check: Check, visited: Set[str]):
        if check.id in resolved_ids:
            return
        if check.id in visited:
            raise ValueError(f"Cyclic dependency detected involving check '{check.id}'")
        visited.add(check.id)
        
        for dep_id in check.dependencies:
            if dep_id not in resolved_ids:
                dep_check = all_known_checks.get(dep_id)
                if dep_check:
                    add_check(dep_check, visited)
                    
        visited.remove(check.id)
        resolved_ids.add(check.id)
        ordered.append(check)

    for c in checks:
        add_check(c, set())

    return ordered


class VerificationRunner:
    def __init__(
        self,
        repo_root: Path,
        run_dir: Path,
        run_id: str,
        profile: str,
        dry_run: bool = False,
        verbose: bool = False,
        max_failure_lines: int = 100,
    ):
        self.repo_root = repo_root
        self.run_dir = run_dir
        self.run_id = run_id
        self.profile = profile
        self.dry_run = dry_run
        self.verbose = verbose
        self.max_failure_lines = max_failure_lines
        self.logs_dir = self.run_dir / "logs"
        self.logs_dir.mkdir(parents=True, exist_ok=True)

    def execute(self, checks: List[Check]) -> RunSummary:
        global _CURRENT_PROCESS, _INTERRUPTED
        _INTERRUPTED = False
        
        # Register signal handlers
        prev_sigint = signal.signal(signal.SIGINT, _signal_handler)
        prev_sigterm = signal.signal(signal.SIGTERM, _signal_handler)

        start_time_dt = datetime.datetime.now(datetime.timezone.utc)
        start_time_iso = start_time_dt.isoformat()
        start_clock = time.perf_counter()

        git_info = get_git_info(self.repo_root)
        results: List[CheckResult] = []
        statuses: Dict[str, Status] = {}

        try:
            for check in checks:
                if _INTERRUPTED:
                    results.append(
                        CheckResult(
                            check_id=check.id,
                            name=check.name,
                            command=check.command,
                            working_dir=check.working_dir,
                            status=Status.INTERRUPTED,
                            exit_code=None,
                            start_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                            end_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                            duration_seconds=0.0,
                            failure_summary=["Execution interrupted by user/signal."],
                        )
                    )
                    continue

                # Check if prerequisites succeeded
                blocked_by = [dep for dep in check.dependencies if statuses.get(dep) != Status.PASSED]
                if blocked_by:
                    res = CheckResult(
                        check_id=check.id,
                        name=check.name,
                        command=check.command,
                        working_dir=check.working_dir,
                        status=Status.BLOCKED,
                        exit_code=None,
                        start_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        end_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        duration_seconds=0.0,
                        failure_summary=[f"Blocked: prerequisite '{', '.join(blocked_by)}' did not pass."],
                        reproduction_command=f"scripts/verify.sh {self.profile}",
                    )
                    results.append(res)
                    statuses[check.id] = Status.BLOCKED
                    print(f"[-] {check.name} ... BLOCKED (prerequisite failed)")
                    continue

                if self.dry_run:
                    print(f"[DRY-RUN] Would run: {check.name} (cd {check.working_dir} && {' '.join(check.command)})")
                    results.append(
                        CheckResult(
                            check_id=check.id,
                            name=check.name,
                            command=check.command,
                            working_dir=check.working_dir,
                            status=Status.SKIPPED,
                            exit_code=0,
                            start_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                            end_time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                            duration_seconds=0.0,
                        )
                    )
                    statuses[check.id] = Status.PASSED
                    continue

                # Execute check
                result = self._run_single_check(check)
                results.append(result)
                statuses[check.id] = result.status

                if result.status == Status.PASSED:
                    counts_str = ""
                    if result.test_counts.get("passed"):
                        counts_str = f" ({result.test_counts['passed']} passed)"
                    print(f"[✓] {check.name} ({result.duration_seconds:.2f}s){counts_str}")
                elif result.status == Status.INTERRUPTED:
                    print(f"[!] {check.name} ... INTERRUPTED")
                else:
                    print(f"[✗] {check.name} ({result.duration_seconds:.2f}s) ... FAILED (exit {result.exit_code})")

        finally:
            # Restore previous signal handlers
            signal.signal(signal.SIGINT, prev_sigint)
            signal.signal(signal.SIGTERM, prev_sigterm)

        end_time_dt = datetime.datetime.now(datetime.timezone.utc)
        end_time_iso = end_time_dt.isoformat()
        total_duration = time.perf_counter() - start_clock

        # Determine overall status
        if any(r.status == Status.INTERRUPTED for r in results):
            overall_status = Status.INTERRUPTED
        elif any(r.status in (Status.FAILED, Status.BLOCKED) for r in results):
            overall_status = Status.FAILED
        elif all(r.status == Status.SKIPPED for r in results) and self.dry_run:
            overall_status = Status.SKIPPED
        else:
            overall_status = Status.PASSED

        # Content invariance verification: verify source did not change during execution
        git_info_end = get_git_info(self.repo_root)
        if not self.dry_run and git_info.get("fingerprint") != git_info_end.get("fingerprint"):
            print("\n[!] INTEGRITY ERROR: Repository files changed during verification execution. Evidence invalidated.", file=sys.stderr)
            overall_status = Status.FAILED
            results.append(
                CheckResult(
                    check_id="integrity-verification",
                    name="Working Tree Invariance Verification",
                    command=["git", "diff"],
                    working_dir=".",
                    status=Status.FAILED,
                    exit_code=1,
                    start_time=start_time_iso,
                    end_time=end_time_iso,
                    duration_seconds=0.0,
                    failure_summary=["Repository source or configuration changed during execution. Verification evidence invalidated."],
                    reproduction_command=f"scripts/verify.sh {self.profile}",
                )
            )
            git_info = git_info_end

        is_partial = (
            self.profile != "full"
            or any(r.check_id in ("targeted-rust", "targeted-frontend") for r in results)
        )

        return RunSummary(
            run_id=self.run_id,
            profile=self.profile,
            start_time=start_time_iso,
            end_time=end_time_iso,
            duration_seconds=total_duration,
            git_info=git_info,
            overall_status=overall_status,
            is_partial=is_partial,
            results=results,
        )

    def _run_single_check(self, check: Check) -> CheckResult:
        global _CURRENT_PROCESS, _INTERRUPTED
        log_file_rel = f"logs/{check.id}.log"
        log_file_path = self.run_dir / log_file_rel
        
        cwd = self.repo_root / check.working_dir
        cmd_str = " ".join(check.command)
        repro_cmd = f"cd {check.working_dir} && {cmd_str}" if check.working_dir != "." else cmd_str

        env = os.environ.copy()
        env.update(check.env)

        start_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        t0 = time.perf_counter()
        
        status = Status.FAILED
        exit_code = -1
        output = ""

        try:
            print(f"[RUN] {check.name} ...")
            proc = subprocess.Popen(
                check.command,
                cwd=cwd,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                preexec_fn=os.setsid if hasattr(os, "setsid") else None,
            )
            _CURRENT_PROCESS = proc

            output, _ = proc.communicate(timeout=check.timeout_seconds)
            exit_code = proc.returncode
            _CURRENT_PROCESS = None

            if _INTERRUPTED:
                status = Status.INTERRUPTED
            elif exit_code == 0:
                status = Status.PASSED
            else:
                status = Status.FAILED

        except subprocess.TimeoutExpired:
            print(f"[!] Check '{check.name}' timed out after {check.timeout_seconds}s.", file=sys.stderr)
            if _CURRENT_PROCESS:
                try:
                    if hasattr(os, "killpg"):
                        os.killpg(os.getpgid(_CURRENT_PROCESS.pid), signal.SIGKILL)
                    else:
                        _CURRENT_PROCESS.kill()
                except Exception:
                    pass
            output += f"\n[ERROR] Command timed out after {check.timeout_seconds} seconds."
            exit_code = 124
            status = Status.FAILED

        except Exception as e:
            output += f"\n[ERROR] Execution failed to spawn: {e}"
            exit_code = 127
            status = Status.FAILED

        finally:
            _CURRENT_PROCESS = None

        duration = time.perf_counter() - t0
        end_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()

        # Sanitize output before saving to log file
        sanitized_output = sanitize_text(output)
        log_file_path.write_text(sanitized_output, encoding="utf-8")

        test_counts = parse_test_counts(check.parser, sanitized_output)
        failures = []

        # Guard against targeted tests silently passing when 0 tests matched across all targets
        total_tests = test_counts.get("passed", 0) + test_counts.get("failed", 0)
        if check.id.startswith("targeted-") and status == Status.PASSED:
            if total_tests == 0:
                if any(k in sanitized_output for k in ("0 passed", "0 tests", "No test files found", "running 0 tests")):
                    status = Status.FAILED
                    exit_code = 1
                    failures = [f"Targeted filter '{' '.join(check.command[2:])}' matched 0 tests across all test targets. No tests were executed."]

        if status in (Status.FAILED, Status.INTERRUPTED):
            if not failures:
                failures = extract_failure_excerpts(check.parser, sanitized_output, self.max_failure_lines)

        return CheckResult(
            check_id=check.id,
            name=check.name,
            command=check.command,
            working_dir=check.working_dir,
            status=status,
            exit_code=exit_code,
            start_time=start_iso,
            end_time=end_iso,
            duration_seconds=duration,
            test_counts=test_counts,
            log_path=str(log_file_path.resolve()),
            failure_summary=failures,
            reproduction_command=repro_cmd,
        )
