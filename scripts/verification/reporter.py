"""Report generation, serialization, and AI-ready failure diagnostics."""
import json
import os
import sys
from pathlib import Path
from typing import Optional

from scripts.verification.fingerprint import check_stale
from scripts.verification.models import RunSummary, Status


def _atomic_write_text(target_path: Path, content: str) -> None:
    """Writes content to a temporary file in the same directory and renames atomically."""
    temp_path = target_path.with_suffix(target_path.suffix + f".tmp.{os.getpid()}")
    try:
        temp_path.write_text(content, encoding="utf-8")
        os.replace(temp_path, target_path)
    except Exception as e:
        if temp_path.exists():
            try:
                temp_path.unlink()
            except OSError:
                pass
        raise e


def write_run_artifacts(summary: RunSummary, run_dir: Path, repo_root: Path) -> None:
    run_dir.mkdir(parents=True, exist_ok=True)

    # 1. results.json
    results_json_path = run_dir / "results.json"
    _atomic_write_text(results_json_path, json.dumps(summary.to_dict(), indent=2))

    # 2. summary.md
    summary_md_path = run_dir / "summary.md"
    summary_md_content = generate_summary_markdown(summary, repo_root)
    _atomic_write_text(summary_md_path, summary_md_content)

    # 3. failures.md
    failures_md_path = run_dir / "failures.md"
    failures_md_content = generate_failures_markdown(summary)
    _atomic_write_text(failures_md_path, failures_md_content)

    # 4. Update 'latest' pointer atomically
    verification_root = run_dir.parent.parent
    latest_pointer = verification_root / "latest"
    latest_id_file = verification_root / "latest_run_id"
    
    try:
        _atomic_write_text(latest_id_file, summary.run_id)
        
        # Create temp symlink and rename atomically if platform supports it
        temp_symlink = verification_root / f"latest.tmp.{os.getpid()}"
        if temp_symlink.is_symlink() or temp_symlink.exists():
            temp_symlink.unlink()
            
        rel_target = Path("runs") / summary.run_id
        temp_symlink.symlink_to(rel_target)
        os.replace(temp_symlink, latest_pointer)
    except Exception:
        # Fallback for systems/filesystems without atomic symlink replacement
        try:
            if latest_pointer.is_symlink() or latest_pointer.exists():
                latest_pointer.unlink()
            rel_target = Path("runs") / summary.run_id
            latest_pointer.symlink_to(rel_target)
        except Exception:
            pass


def generate_summary_markdown(summary: RunSummary, repo_root: Path) -> str:
    status_icon = "🟢" if summary.overall_status == Status.PASSED else "🔴"
    git = summary.git_info
    dirty_str = " (dirty)" if git.get("is_dirty") else " (clean)"
    
    is_stale, stale_reason = check_stale(repo_root, git)
    banners = []
    if is_stale:
        banners.append(f"> ⚠️ **STALE WARNING**: {stale_reason}")
    if summary.is_partial:
        banners.append(f"> ℹ️ **PARTIAL VERIFICATION**: Profile `{summary.profile}` executed a subset of checks. This does NOT represent a complete regression pass.")

    banner_str = "\n".join(banners) + "\n" if banners else ""

    lines = [
        f"# {status_icon} Verification Summary: {summary.overall_status.value.upper()}",
        banner_str,
        f"* **Run ID**: `{summary.run_id}`",
        f"* **Profile**: `{summary.profile}`",
        f"* **Branch**: `{git.get('branch', 'unknown')}` ({git.get('short_commit', 'unknown')}{dirty_str})",
        f"* **Fingerprint**: `{git.get('fingerprint', 'unknown')}`",
        f"* **Duration**: {summary.duration_seconds:.2f}s",
        f"* **Timestamp**: {summary.start_time}",
        "",
        "| Status | Check | Duration | Tests | Log |",
        "| :--- | :--- | :--- | :--- | :--- |",
    ]

    for r in summary.results:
        s_icon = "PASS" if r.status == Status.PASSED else r.status.value.upper()
        if r.status == Status.PASSED:
            s_str = f"✅ `{s_icon}`"
        elif r.status == Status.BLOCKED:
            s_str = f"⛔ `{s_icon}`"
        elif r.status == Status.INTERRUPTED:
            s_str = f"⚠️ `{s_icon}`"
        else:
            s_str = f"❌ `{s_icon}`"

        test_str = "-"
        if r.test_counts.get("passed") or r.test_counts.get("failed"):
            test_str = f"{r.test_counts.get('passed', 0)} passed"
            if r.test_counts.get("failed", 0) > 0:
                test_str += f", {r.test_counts['failed']} failed"

        rel_log = Path(r.log_path).name if r.log_path else "-"
        lines.append(f"| {s_str} | **{r.name}** | {r.duration_seconds:.2f}s | {test_str} | `{rel_log}` |")

    lines.append("")
    return "\n".join(lines)


def generate_failures_markdown(summary: RunSummary) -> str:
    failures = [r for r in summary.results if r.status in (Status.FAILED, Status.BLOCKED, Status.INTERRUPTED)]
    if not failures:
        return "# Verification Failures\n\nAll checks completed successfully. No failures recorded.\n"

    git = summary.git_info
    lines = [
        f"# Verification Failures (Run `{summary.run_id}`)",
        f"* **Overall Status**: {summary.overall_status.value.upper()}",
        f"* **Profile**: `{summary.profile}`",
        f"* **Commit**: `{git.get('short_commit', 'unknown')}` (`{git.get('commit', 'unknown')}`)",
        f"* **Fingerprint**: `{git.get('fingerprint', 'unknown')}`",
        f"* **Failed/Blocked Checks**: {len(failures)}",
        "",
        "---",
    ]

    for r in failures:
        lines.extend([
            f"## [{r.status.value.upper()}] {r.name} (`{r.check_id}`)",
            f"* **Exit Code**: `{r.exit_code}`",
            f"* **Working Directory**: `{r.working_dir}`",
            f"* **Reproduction Command**: `{r.reproduction_command}`",
            f"* **Full Log**: `{r.log_path}`",
            "",
            "### Diagnostics & Error Excerpt:",
            "```text",
        ])
        if r.failure_summary:
            lines.extend(r.failure_summary)
        else:
            lines.append("No specific failure pattern isolated. Inspect full log file.")
        lines.extend([
            "```",
            "",
            "---",
        ])

    return "\n".join(lines)


def load_latest_summary(verification_root: Path) -> Optional[RunSummary]:
    target_json = verification_root / "latest" / "results.json"
    if not target_json.exists():
        latest_id_file = verification_root / "latest_run_id"
        if latest_id_file.exists():
            try:
                run_id = latest_id_file.read_text(encoding="utf-8").strip()
                target_json = verification_root / "runs" / run_id / "results.json"
            except OSError:
                return None

    if not target_json.exists():
        return None

    try:
        raw_text = target_json.read_text(encoding="utf-8")
        if not raw_text.strip():
            print("[VERIFY] Warning: Evidence file 'results.json' is empty.", file=sys.stderr)
            return None
        data = json.loads(raw_text)
        return RunSummary.from_dict(data)
    except (json.JSONDecodeError, KeyError, ValueError, OSError) as e:
        print(f"[VERIFY] Warning: Malformed or corrupt verification evidence ({e}).", file=sys.stderr)
        return None
