import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from deployment_changes import select, targets_for_paths


class DeploymentChangesTests(unittest.TestCase):
    def test_path_groups_and_shared_files(self):
        cases = [
            (["rust_api/src/main.rs"], (True, False)),
            (["frontend/src/app/main.tsx"], (False, True)),
            (["rust_api/src/main.rs", "frontend/src/app/main.tsx"], (True, True)),
            (["docker-compose.yml", "scripts/generate_env.py"], (True, False)),
            (["wrangler.toml"], (False, True)),
            (["scripts/deployment_changes.py"], (True, True)),
            ([".github/workflows/deploy.yml"], (True, True)),
            ([".github/workflows/deploy-staging.yml"], (True, True)),
            (["docs/OPERATIONS.md", "README.md"], (False, False)),
            # Non-deployment verification, documentation, and agent instruction changes
            (["scripts/verify.sh"], (False, False)),
            (["scripts/verification/runner.py"], (False, False)),
            (["scripts/sync_agent_rules.py"], (False, False)),
            ([".github/workflows/ci.yml"], (False, False)),
            ([".github/copilot-instructions.md"], (False, False)),
            ([".cursorrules"], (False, False)),
            ([".clinerules"], (False, False)),
            ([".kilorules"], (False, False)),
            (["AGENTS.md", "CLAUDE.md", "docs/developer-verification.md"], (False, False)),
        ]
        for paths, expected in cases:
            with self.subTest(paths=paths):
                self.assertEqual(targets_for_paths(paths), expected)

    def test_manual_targets(self):
        for target, expected in [("all", (True, True)), ("backend", (True, False)), ("frontend", (False, True))]:
            with self.subTest(target=target):
                self.assertEqual(select("workflow_dispatch", "", "", target), expected)

    def test_unknown_or_missing_base_fails_safe(self):
        self.assertEqual(select("push", "0" * 40, "head", "all"), (True, True))
        self.assertEqual(select("push", "not-a-commit", "also-invalid", "all"), (True, True))
        self.assertEqual(select("unexpected", "before", "head", "all"), (True, True))

    def test_multiple_commits_and_cross_component_move(self):
        with tempfile.TemporaryDirectory() as directory:
            def git(*args):
                return subprocess.run(["git", *args], cwd=directory, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()
            git("init", "-q")
            git("config", "user.email", "test@example.invalid")
            git("config", "user.name", "Deployment Test")
            root = Path(directory)
            (root / "frontend").mkdir()
            (root / "rust_api").mkdir()
            (root / "frontend/old.txt").write_text("previous")
            git("add", ".")
            git("commit", "-qm", "base")
            base = git("rev-parse", "HEAD")
            git("mv", "frontend/old.txt", "rust_api/moved.txt")
            git("commit", "-qm", "move")
            (root / "rust_api/another.txt").write_text("backend")
            git("add", ".")
            git("commit", "-qm", "second")
            head = git("rev-parse", "HEAD")
            # Git compares the pre-push commit to the final commit, not only HEAD^.
            real_previous = os.getcwd()
            try:
                os.chdir(directory)
                self.assertEqual(select("push", base, head, ""), (True, True))
                self.assertEqual(select("push", git("rev-parse", "HEAD^"), head, ""), (True, False))
            finally:
                os.chdir(real_previous)


if __name__ == "__main__":
    unittest.main()
