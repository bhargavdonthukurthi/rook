"""Log and error output parsers for test runners and compilers."""
import re
from typing import Dict, List, Tuple


def parse_test_counts(parser: str, output: str) -> Dict[str, int]:
    counts = {"passed": 0, "failed": 0, "skipped": 0}
    if not output:
        return counts

    if parser in ("cargo-test", "rust"):
        # Match lines like: test result: FAILED. 12 passed; 2 failed; 1 ignored;
        # Multiple test binaries can run in one cargo test session
        matches = re.findall(
            r"test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored",
            output,
        )
        for passed, failed, ignored in matches:
            counts["passed"] += int(passed)
            counts["failed"] += int(failed)
            counts["skipped"] += int(ignored)

    elif parser == "vitest":
        # Example: Tests  2 failed | 15 passed | 1 skipped (18)
        # Or: Tests  15 passed (15)
        passed_m = re.search(r"(\d+)\s+passed", output)
        failed_m = re.search(r"(\d+)\s+failed", output)
        skipped_m = re.search(r"(\d+)\s+skipped", output)
        if passed_m:
            counts["passed"] = int(passed_m.group(1))
        if failed_m:
            counts["failed"] = int(failed_m.group(1))
        if skipped_m:
            counts["skipped"] = int(skipped_m.group(1))

    elif parser in ("node-test", "node"):
        pass_m = re.search(r"# pass\s+(\d+)", output) or re.search(r"pass\s+(\d+)", output)
        fail_m = re.search(r"# fail\s+(\d+)", output) or re.search(r"fail\s+(\d+)", output)
        if pass_m:
            counts["passed"] = int(pass_m.group(1))
        if fail_m:
            counts["failed"] = int(fail_m.group(1))

    elif parser in ("unittest", "python"):
        ran_m = re.search(r"Ran (\d+) test", output)
        if ran_m:
            total = int(ran_m.group(1))
            fail_m = re.search(r"failures=(\d+)", output)
            err_m = re.search(r"errors=(\d+)", output)
            failed = (int(fail_m.group(1)) if fail_m else 0) + (int(err_m.group(1)) if err_m else 0)
            counts["failed"] = failed
            counts["passed"] = max(0, total - failed)

    return counts


def extract_failure_excerpts(parser: str, output: str, max_lines: int = 100) -> List[str]:
    if not output:
        return []

    lines = [line.rstrip() for line in output.splitlines()]
    extracted: List[str] = []

    if parser in ("cargo-check", "cargo-test", "rust"):
        in_failure_block = False
        in_compiler_error = False
        captured = []
        error_context_count = 0
        for line in lines:
            if "error[" in line or (line.startswith("error:") and not line.startswith("error: could not compile")):
                in_compiler_error = True
                error_context_count = 0
                captured.append(line)
            elif in_compiler_error:
                captured.append(line)
                error_context_count += 1
                if error_context_count > 10 or line.strip() == "":
                    in_compiler_error = False
            elif line.startswith("failures:") or "---- " in line:
                in_failure_block = True
                captured.append(line)
            elif in_failure_block:
                if line.startswith("test result:"):
                    in_failure_block = False
                    captured.append(line)
                else:
                    captured.append(line)
            elif "assertion `" in line or "panicked at" in line:
                captured.append(line)
            elif line.startswith("error: could not compile"):
                captured.append(line)
        extracted = captured if captured else [line for line in lines if "error" in line.lower() or "fail" in line.lower()]

    elif parser == "vitest":
        captured = []
        in_error = False
        for line in lines:
            if "FAIL " in line or "AssertionError:" in line or "Error:" in line:
                in_error = True
                captured.append(line)
            elif in_error:
                if line.strip().startswith("at ") or "❯" in line or line.strip() == "":
                    captured.append(line)
                else:
                    if len(captured) > 5 and not any(k in line for k in ("FAIL", "Error", "expected")):
                        in_error = False
                    captured.append(line)
        extracted = captured if captured else [line for line in lines if "error" in line.lower() or "fail" in line.lower()]

    elif parser in ("eslint", "lint"):
        extracted = [line for line in lines if "error" in line.lower() or "problems (" in line.lower()]

    else:
        # Generic parser
        error_lines = []
        for i, line in enumerate(lines):
            low = line.lower()
            if any(k in low for k in ("error", "failed", "failure", "fatal", "panic")):
                start = max(0, i - 1)
                end = min(len(lines), i + 3)
                error_lines.extend(lines[start:end])
        extracted = error_lines

    # Deduplicate consecutive identical lines
    deduped = []
    for line in extracted:
        if not deduped or deduped[-1] != line:
            deduped.append(line)

    if len(deduped) > max_lines:
        truncated = deduped[:max_lines]
        truncated.append(f"... [output truncated: {len(deduped) - max_lines} more lines in full log]")
        return truncated

    return deduped if deduped else lines[-min(20, len(lines)):]
