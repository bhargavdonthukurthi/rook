"""Deterministic content-based repository fingerprinting and stale evidence detection."""
import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

CRITICAL_CONFIG_FILES = [
    "frontend/pnpm-lock.yaml",
    "rust_api/Cargo.lock",
    "scripts/verify.sh",
    "scripts/sync_agent_rules.py",
    "docs/engineering/verification-policy.md",
]


def run_git_bytes(args: List[str], cwd: Path) -> bytes:
    try:
        res = subprocess.run(
            ["git"] + args,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        return res.stdout
    except (subprocess.SubprocessError, OSError):
        return b""


def run_git_str(args: List[str], cwd: Path) -> str:
    return run_git_bytes(args, cwd).decode("utf-8", errors="replace").strip()


def hash_file_content(path: Path) -> bytes:
    if not path.is_file():
        return b""
    try:
        hasher = hashlib.sha256()
        with open(path, "rb") as f:
            while chunk := f.read(65536):
                hasher.update(chunk)
        return hasher.digest()
    except OSError:
        return b""


def get_git_info(repo_root: Path) -> Dict[str, Any]:
    """Computes a deterministic content-based fingerprint of the repository."""
    branch = run_git_str(["branch", "--show-current"], repo_root) or "detached"
    commit = run_git_str(["rev-parse", "HEAD"], repo_root) or "unknown"
    short_commit = commit[:8] if commit != "unknown" else "unknown"
    
    status_porcelain = run_git_str(["status", "--porcelain"], repo_root)
    is_dirty = bool(status_porcelain)

    hasher = hashlib.sha256()
    
    # 1. Base commit
    hasher.update(b"HEAD:" + commit.encode("utf-8") + b"\n")
    
    # 2. Content diff of staged changes (binary patch)
    staged_diff = run_git_bytes(["diff", "--cached", "--binary", "--no-color", "--find-renames"], repo_root)
    hasher.update(b"STAGED:" + hashlib.sha256(staged_diff).digest() + b"\n")
    
    # 3. Content diff of unstaged changes (binary patch, includes tracked deletions and modifications)
    unstaged_diff = run_git_bytes(["diff", "--binary", "--no-color", "--find-renames"], repo_root)
    hasher.update(b"UNSTAGED:" + hashlib.sha256(unstaged_diff).digest() + b"\n")
    
    # 4. Relevant untracked files (strictly excluding gitignored files)
    untracked_files_raw = run_git_str(["ls-files", "--others", "--exclude-standard"], repo_root)
    untracked_list = sorted([line.strip() for line in untracked_files_raw.splitlines() if line.strip()])
    
    for rel_file in untracked_list:
        file_path = repo_root / rel_file
        if file_path.is_file():
            hasher.update(b"UNTRACKED:" + rel_file.encode("utf-8") + b":" + hash_file_content(file_path) + b"\n")

    # 5. Lockfiles and verification configuration files
    for rel_cfg in CRITICAL_CONFIG_FILES:
        cfg_path = repo_root / rel_cfg
        if cfg_path.is_file():
            hasher.update(b"CONFIG:" + rel_cfg.encode("utf-8") + b":" + hash_file_content(cfg_path) + b"\n")

    fingerprint = hasher.hexdigest()[:24]

    return {
        "branch": branch,
        "commit": commit,
        "short_commit": short_commit,
        "is_dirty": is_dirty,
        "fingerprint": fingerprint,
    }


def check_stale(repo_root: Path, stored_git_info: Dict[str, Any]) -> Tuple[bool, str]:
    """Validates stored verification metadata against current repository state."""
    if not stored_git_info or not isinstance(stored_git_info, dict):
        return True, "Missing or corrupt verification git metadata."
        
    stored_commit = stored_git_info.get("commit")
    if not stored_commit:
        return True, "No commit recorded in verification metadata."

    current_info = get_git_info(repo_root)
    
    if stored_commit != current_info["commit"]:
        return True, (
            f"HEAD commit changed (evidence recorded on {stored_git_info.get('short_commit', 'unknown')}, "
            f"current is {current_info['short_commit']})."
        )
        
    stored_fingerprint = stored_git_info.get("fingerprint")
    if not stored_fingerprint or stored_fingerprint != current_info["fingerprint"]:
        return True, "Working tree or configuration content modified since verification was executed."
        
    return False, "Evidence is current with repository state."
