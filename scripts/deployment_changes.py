#!/usr/bin/env python3
"""Select deployment targets for an entire push; uncertainty deploys both.

Changes limited to verification tooling, agent governance, documentation,
and test orchestration do not trigger application deployments.
"""
import os
import subprocess
import sys

SHARED = {
    "scripts/deployment_changes.py",
    ".github/workflows/deploy.yml",
    ".github/workflows/deploy-staging.yml",
}

NON_DEPLOYMENT_PREFIXES = (
    "docs/",
    ".verification/",
    ".cursor/",
    "scripts/verification/",
)

NON_DEPLOYMENT_EXACT = {
    "scripts/verify.sh",
    "scripts/sync_agent_rules.py",
    "scripts/test_deployment_changes.py",
    "scripts/check-version-bump.test.mjs",
    ".github/workflows/ci.yml",
    ".github/copilot-instructions.md",
    ".cursorrules",
    ".clinerules",
    ".kilorules",
    ".gitignore",
}


def is_non_deployment_path(path: str) -> bool:
    if path.endswith(".md"):
        return True
    if path in NON_DEPLOYMENT_EXACT:
        return True
    if any(path.startswith(prefix) for prefix in NON_DEPLOYMENT_PREFIXES):
        return True
    return False


def targets_for_paths(paths):
    backend = False
    frontend = False
    for path in paths:
        if path in SHARED:
            backend = frontend = True
        elif is_non_deployment_path(path):
            continue
        elif path.startswith("frontend/") or path == "wrangler.toml":
            frontend = True
        elif path.startswith(("rust_api/", "scripts/")) or path in {
            "docker-compose.yml", "docker-compose.staging.yml"
        }:
            backend = True
    return backend, frontend


def select(event, before, head, target):
    if event == "workflow_dispatch":
        return target in ("all", "backend"), target in ("all", "frontend")
    if event != "push" or not before or not head or set(before) == {"0"}:
        return True, True
    try:
        # --no-renames includes both paths, so moves between components deploy both.
        result = subprocess.run(
            ["git", "diff", "--no-renames", "--name-only", "-z", before, head, "--"],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
    except (OSError, subprocess.CalledProcessError):
        print("Unable to compare commits; selecting both deployment targets.", file=sys.stderr)
        return True, True
    paths = [os.fsdecode(path) for path in result.stdout.split(b"\0") if path]
    return targets_for_paths(paths)


def main():
    event = os.environ.get("GITHUB_EVENT_NAME", "")
    target = os.environ.get("DEPLOY_TARGET") or "all"
    if event == "workflow_dispatch" and target not in ("all", "backend", "frontend"):
        raise SystemExit("Unknown deployment target")
    backend, frontend = select(event, os.environ.get("GITHUB_EVENT_BEFORE", ""), os.environ.get("GITHUB_SHA", ""), target)
    print(f"backend={str(backend).lower()}")
    print(f"frontend={str(frontend).lower()}")


if __name__ == "__main__":
    main()
