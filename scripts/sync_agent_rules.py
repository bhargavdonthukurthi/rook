#!/usr/bin/env python3
"""Synchronize canonical AI agent verification and governance rules across instruction files."""
import argparse
import os
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

CANONICAL_POLICY_PATH = REPO_ROOT / "docs" / "engineering" / "verification-policy.md"

MANAGED_BEGIN = "<!-- BEGIN MANAGED VERIFICATION POLICY -->"
MANAGED_END = "<!-- END MANAGED VERIFICATION POLICY -->"

MANAGED_CONTENT = f"""{MANAGED_BEGIN}
### Universal AI Agent Verification & Governance Policy
1. **Division of Responsibility**: AI agents implement code, reason, review, write tests, and diagnose defects. Developers and GitHub Actions execute application verification.
2. **Execution Prohibitions (without explicit developer authorization)**:
   - Do NOT run application tests (`cargo test`, `pnpm test`), builds (`pnpm build`, `cargo check`), lint (`pnpm lint`, `cargo clippy`).
   - Do NOT run browser acceptance or Playwright suites (`pnpm test:e2e*`).
   - Do NOT trigger or rerun CI workflows or jobs.
   - Do NOT reinstall dependencies (`pnpm install`) or clear build caches (`cargo clean`).
   - Do NOT push, merge, or deploy (`git push`, PR merges, releases).
3. **Mandatory Agent Obligations**:
   - Provide exact developer verification commands after implementation (`scripts/verify.sh <profile>`).
   - Inspect existing verification reports under `.verification/runs/latest/` instead of repeating successful checks.
   - Investigate failure reports without executing unapproved suites or unrelated changes.
   - Never fabricate passing results, weaken tests, or bypass security controls.
   - Explicitly report verification as pending (`Verification: PENDING`) when verification has not been executed.
* **Canonical Policy**: See `docs/engineering/verification-policy.md`. Synchronize with `python3 scripts/sync_agent_rules.py`.
{MANAGED_END}"""

TARGET_FILES = [
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    "CHATGPT.md",
    "frontend/AGENTS.md",
    ".github/copilot-instructions.md",
    ".cursorrules",
    ".cursor/rules/verification.mdc",
    ".clinerules",
    ".kilorules",
]

NEW_FILE_TEMPLATES = {
    ".github/copilot-instructions.md": (
        "# GitHub Copilot Repository Instructions\n\n"
        "Guidelines and operational boundaries for GitHub Copilot in the SoloHQ (`rook`) repository.\n\n"
    ),
    ".cursorrules": (
        "# Cursor Rules\n\n"
        "Operational rules for Cursor AI agents in the SoloHQ (`rook`) repository.\n\n"
    ),
    ".cursor/rules/verification.mdc": (
        "---\n"
        "description: Verification and execution boundaries for AI coding agents\n"
        "globs: **/*\n"
        "---\n\n"
        "# Cursor Verification Rules\n\n"
    ),
    ".clinerules": (
        "# Cline Agent Rules\n\n"
        "Governance and verification policy for Cline agents working in SoloHQ (`rook`).\n\n"
    ),
    ".kilorules": (
        "# Kilo Agent Rules\n\n"
        "Governance and verification policy for Kilo agents working in SoloHQ (`rook`).\n\n"
    ),
}

BLOCK_REGEX = re.compile(
    re.escape(MANAGED_BEGIN) + r".*?" + re.escape(MANAGED_END),
    re.DOTALL,
)


def get_target_path(rel_path: str) -> Path:
    return REPO_ROOT / rel_path


def apply_managed_block(content: str, rel_path: str) -> str:
    if BLOCK_REGEX.search(content):
        return BLOCK_REGEX.sub(MANAGED_CONTENT, content)
    
    lines = content.splitlines(keepends=True)
    insert_idx = 0
    
    for i, line in enumerate(lines):
        if line.startswith("# "):
            insert_idx = i + 1
            while insert_idx < len(lines) and lines[insert_idx].strip() == "":
                insert_idx += 1
            break
            
    header_part = "".join(lines[:insert_idx])
    rest_part = "".join(lines[insert_idx:])
    
    separator = "\n" if header_part and not header_part.endswith("\n\n") else ""
    trailing_sep = "\n\n" if rest_part and not rest_part.startswith("\n") else "\n"
    
    return f"{header_part}{separator}{MANAGED_CONTENT}{trailing_sep}{rest_part}"


def sync_files() -> int:
    updated = []
    created = []
    
    for rel_path in TARGET_FILES:
        target_path = get_target_path(rel_path)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        
        if not target_path.exists():
            prefix = NEW_FILE_TEMPLATES.get(rel_path, f"# {rel_path}\n\n")
            new_content = f"{prefix}{MANAGED_CONTENT}\n"
            target_path.write_text(new_content, encoding="utf-8")
            created.append(rel_path)
        else:
            old_content = target_path.read_text(encoding="utf-8")
            new_content = apply_managed_block(old_content, rel_path)
            if old_content != new_content:
                target_path.write_text(new_content, encoding="utf-8")
                updated.append(rel_path)
                
    if created:
        print(f"Created {len(created)} instruction file(s): {', '.join(created)}")
    if updated:
        print(f"Updated {len(updated)} instruction file(s): {', '.join(updated)}")
    if not created and not updated:
        print("All agent instruction files already synchronized.")
    return 0


def check_sync() -> int:
    missing = []
    outdated = []
    
    for rel_path in TARGET_FILES:
        target_path = get_target_path(rel_path)
        if not target_path.exists():
            missing.append(rel_path)
            continue
            
        content = target_path.read_text(encoding="utf-8")
        matches = BLOCK_REGEX.findall(content)
        if len(matches) == 0:
            outdated.append(f"{rel_path} (missing managed block)")
        elif len(matches) > 1:
            outdated.append(f"{rel_path} (duplicate managed blocks)")
        elif matches[0].strip() != MANAGED_CONTENT.strip():
            outdated.append(f"{rel_path} (content drift)")
            
    if missing or outdated:
        if missing:
            print(f"Missing instruction file(s): {', '.join(missing)}", file=sys.stderr)
        if outdated:
            print(f"Outdated/unmatched instruction file(s): {', '.join(outdated)}", file=sys.stderr)
        print("Run 'python3 scripts/sync_agent_rules.py' to synchronize.", file=sys.stderr)
        return 1
        
    print("All agent instruction files are in sync.")
    return 0


def main():
    parser = argparse.ArgumentParser(description="Synchronize AI agent governance policy.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check whether instruction files are in sync without modifying them.",
    )
    args = parser.parse_args()
    
    if args.check:
        sys.exit(check_sync())
    else:
        sys.exit(sync_files())


if __name__ == "__main__":
    main()
