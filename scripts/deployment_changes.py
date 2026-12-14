#!/usr/bin/env python3
"""Select deployment targets for an entire push; uncertainty deploys both."""
import os
import subprocess
import sys


SHARED = {
    "scripts/deployment_changes.py",
    ".github/workflows/deploy.yml",
    ".github/workflows/deploy-staging.yml",
}


def targets_for_paths(paths):
    backend = False
    frontend = False
    for path in paths:
        if path in SHARED:
            backend = frontend = True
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
