#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Parses a semantic version string.
 * Supports:
 * - standard semver: 1.2.3
 * - with prerelease: 1.2.3-beta.1
 * - with build number: 1.0.0+1 (standard for Flutter pubspec.yaml)
 */
export function parseVersion(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  const match = cleaned.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/);
  if (!match) {
    return {
      raw: cleaned,
      major: 0,
      minor: 0,
      patch: 0,
      prerelease: null,
      build: null,
      isFallback: true,
    };
  }
  return {
    raw: cleaned,
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
    prerelease: match[4] || null,
    build: match[5] || null,
    isFallback: false,
  };
}

/**
 * Compares two versions:
 * Returns:
 *   1 if newVersion > oldVersion
 *   0 if newVersion === oldVersion
 *  -1 if newVersion < oldVersion
 */
export function compareSemver(newRaw, oldRaw) {
  if (newRaw === oldRaw) return 0;
  const vNew = parseVersion(newRaw);
  const vOld = parseVersion(oldRaw);
  if (!vNew || !vOld) return 0;

  if (vNew.isFallback || vOld.isFallback) {
    return newRaw !== oldRaw ? 1 : 0;
  }

  if (vNew.major !== vOld.major) return vNew.major > vOld.major ? 1 : -1;
  if (vNew.minor !== vOld.minor) return vNew.minor > vOld.minor ? 1 : -1;
  if (vNew.patch !== vOld.patch) return vNew.patch > vOld.patch ? 1 : -1;

  // Prerelease comparison: normal version > prerelease version
  if (vNew.prerelease && !vOld.prerelease) return -1;
  if (!vNew.prerelease && vOld.prerelease) return 1;
  if (vNew.prerelease && vOld.prerelease && vNew.prerelease !== vOld.prerelease) {
    return vNew.prerelease.localeCompare(vOld.prerelease, undefined, { numeric: true });
  }

  // Flutter / semver build number comparison: e.g. 1.0.0+2 vs 1.0.0+1
  if (vNew.build && vOld.build) {
    const bNewNum = parseInt(vNew.build, 10);
    const bOldNum = parseInt(vOld.build, 10);
    if (!Number.isNaN(bNewNum) && !Number.isNaN(bOldNum)) {
      if (bNewNum !== bOldNum) return bNewNum > bOldNum ? 1 : -1;
    } else {
      const cmp = vNew.build.localeCompare(vOld.build, undefined, { numeric: true });
      if (cmp !== 0) return cmp > 0 ? 1 : -1;
    }
  } else if (vNew.build && !vOld.build) {
    return 1;
  } else if (!vNew.build && vOld.build) {
    return -1;
  }

  return 0;
}

export const COMPONENTS = [
  {
    name: 'Frontend (React/Web)',
    id: 'frontend',
    versionFile: 'frontend/package.json',
    parseVersion: (content) => {
      try {
        const pkg = JSON.parse(content);
        return pkg.version || null;
      } catch {
        return null;
      }
    },
    isCodeFile: (filePath) => {
      if (!filePath.startsWith('frontend/')) return false;
      const rel = filePath.slice('frontend/'.length);
      // Non-code or purely meta files
      if (rel === 'package.json' || rel === 'pnpm-lock.yaml') return false;
      if (rel.endsWith('.md')) return false;
      if (rel.startsWith('docs/')) return false;
      if (rel.startsWith('dist/') || rel.startsWith('.storybook/') || rel.startsWith('storybook-static/')) return false;
      if (rel === '.mcp.json' || rel === '.gitignore' || rel === '.env.example' || rel.startsWith('.env.')) return false;
      // Meaningful source/config files
      return (
        rel.startsWith('src/') ||
        rel.startsWith('public/') ||
        rel.startsWith('scripts/') ||
        rel === 'index.html' ||
        rel.startsWith('vite.config.') ||
        rel.startsWith('tailwind.config.') ||
        rel.startsWith('tsconfig') ||
        rel === 'components.json' ||
        rel.startsWith('playwright.')
      );
    },
  },
  {
    name: 'Backend (FastAPI)',
    id: 'backend',
    versionFile: 'backend/app/main.py',
    parseVersion: (content) => {
      const match = content.match(/(?:__version__|version)\s*=\s*["']([^"']+)["']/);
      return match ? match[1] : null;
    },
    isCodeFile: (filePath) => {
      if (!filePath.startsWith('backend/')) return false;
      const rel = filePath.slice('backend/'.length);
      if (rel.endsWith('.md') || rel === 'README.md' || rel === '.gitignore') return false;
      if (rel.startsWith('.venv/') || rel.startsWith('.pytest_cache/') || rel.includes('__pycache__/')) return false;
      if (rel === '.env.example' || rel.startsWith('.env.')) return false;
      if (rel.startsWith('data/')) return false;
      return (
        rel.startsWith('app/') ||
        rel.startsWith('tests/') ||
        rel.startsWith('scripts/') ||
        rel === 'Dockerfile' ||
        rel === 'requirements.txt' ||
        rel === 'pyproject.toml'
      );
    },
  },
  {
    name: 'Flutter (Client)',
    id: 'flutter',
    versionFile: 'pubspec.yaml',
    parseVersion: (content) => {
      const match = content.match(/^version:\s*([^\s#]+)/m);
      return match ? match[1] : null;
    },
    isCodeFile: (filePath) => {
      if (filePath === 'pubspec.yaml' || filePath === 'pubspec.lock') return false;
      if (filePath.endsWith('.md')) return false;
      if (filePath.startsWith('.dart_tool/') || filePath.startsWith('build/')) return false;
      const flutterRoots = ['lib/', 'test/', 'assets/', 'android/', 'ios/', 'web/', 'windows/', 'linux/', 'macos/'];
      return flutterRoots.some((prefix) => filePath.startsWith(prefix));
    },
  },
  {
    name: 'Backend (Rust)',
    id: 'rust_api',
    versionFile: 'rust_api/Cargo.toml',
    parseVersion: (content) => {
      const match = content.match(/^version\s*=\s*["']([^"']+)["']/m);
      return match ? match[1] : null;
    },
    isCodeFile: (filePath) => {
      if (!filePath.startsWith('rust_api/')) return false;
      const rel = filePath.slice('rust_api/'.length);
      if (rel.endsWith('.md') || rel === 'README.md' || rel === '.gitignore') return false;
      if (rel.startsWith('target/') || rel.startsWith('data/')) return false;
      if (rel === '.env.example' || rel.startsWith('.env.')) return false;
      return (
        rel.startsWith('src/') ||
        rel.startsWith('tests/') ||
        rel === 'Dockerfile' ||
        rel === 'Cargo.lock'
      );
    },
  },
];

/**
 * Evaluates whether a component has code changes and whether its version was bumped.
 */
export function evaluateComponent({ component, changedFiles, getFileContentAtRef, getCurrentFileContent }) {
  const codeChanges = changedFiles.filter((f) => component.isCodeFile(f));
  const hasCodeChanges = codeChanges.length > 0;

  const currentContent = getCurrentFileContent(component.versionFile);
  const currentVersion = currentContent ? component.parseVersion(currentContent) : null;

  const baseContent = getFileContentAtRef(component.versionFile);
  const baseVersion = baseContent ? component.parseVersion(baseContent) : null;

  if (!hasCodeChanges) {
    return {
      component,
      hasCodeChanges: false,
      codeChanges: [],
      currentVersion,
      baseVersion,
      passed: true,
      reason: 'No code changes detected in this component.',
    };
  }

  if (!currentVersion) {
    return {
      component,
      hasCodeChanges: true,
      codeChanges,
      currentVersion,
      baseVersion,
      passed: false,
      reason: `Could not parse current version from ${component.versionFile}.`,
    };
  }

  // If there was no prior version file at the base ref (e.g. new component), it's accepted
  if (!baseVersion) {
    return {
      component,
      hasCodeChanges: true,
      codeChanges,
      currentVersion,
      baseVersion,
      passed: true,
      reason: `New component initial version: ${currentVersion}.`,
    };
  }

  const comparison = compareSemver(currentVersion, baseVersion);
  if (comparison > 0) {
    return {
      component,
      hasCodeChanges: true,
      codeChanges,
      currentVersion,
      baseVersion,
      passed: true,
      reason: `Version successfully bumped from ${baseVersion} to ${currentVersion}.`,
    };
  }

  if (comparison === 0) {
    return {
      component,
      hasCodeChanges: true,
      codeChanges,
      currentVersion,
      baseVersion,
      passed: false,
      reason: `Code changes detected, but ${component.versionFile} version remains ${currentVersion} (unchanged from ${baseVersion}).`,
    };
  }

  return {
    component,
    hasCodeChanges: true,
    codeChanges,
    currentVersion,
    baseVersion,
    passed: false,
    reason: `Version was downgraded from ${baseVersion} to ${currentVersion}!`,
  };
}

/**
 * Helper to execute git command safely.
 */
function runGit(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolves the comparison base ref.
 */
export function resolveComparisonRef(options = {}) {
  if (options.base) {
    return options.base;
  }

  if (process.env.CHECK_BASE) {
    return process.env.CHECK_BASE;
  }

  // PR target branch in GitHub Actions
  const githubBaseRef = process.env.GITHUB_BASE_REF;
  if (githubBaseRef) {
    if (runGit(`git rev-parse --verify origin/${githubBaseRef}`)) {
      return `origin/${githubBaseRef}`;
    }
    if (runGit(`git rev-parse --verify ${githubBaseRef}`)) {
      return githubBaseRef;
    }
  }

  // Push event previous commit
  const githubEventBefore = process.env.GITHUB_EVENT_BEFORE;
  if (githubEventBefore && githubEventBefore !== '0000000000000000000000000000000000000000') {
    if (runGit(`git rev-parse --verify ${githubEventBefore}`)) {
      return githubEventBefore;
    }
  }

  // Fallback to HEAD~1 if commit history has >= 2 commits
  if (runGit('git rev-parse --verify HEAD~1')) {
    return 'HEAD~1';
  }

  // Fallback to origin/main or origin/develop or main
  for (const candidate of ['origin/main', 'origin/develop', 'main', 'develop']) {
    if (runGit(`git rev-parse --verify ${candidate}`)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Returns changed files between base and head.
 */
export function getChangedFilesFromGit(baseRef, headRef) {
  // If baseRef is a branch or ref, find the merge base for accurate branch diffing
  let compareTarget = baseRef;
  const mergeBase = runGit(`git merge-base ${baseRef} ${headRef || 'HEAD'}`);
  if (mergeBase) {
    compareTarget = mergeBase;
  }

  const diffCmd = headRef
    ? `git diff --name-only ${compareTarget} ${headRef}`
    : `git diff --name-only ${compareTarget}`;

  const diffOutput = runGit(diffCmd) || '';
  const changed = new Set(diffOutput.split('\n').map((s) => s.trim()).filter(Boolean));

  // If comparing against working tree (no headRef), include untracked files
  if (!headRef) {
    const untrackedOutput = runGit('git ls-files --others --exclude-standard') || '';
    for (const f of untrackedOutput.split('\n').map((s) => s.trim()).filter(Boolean)) {
      changed.add(f);
    }
  }

  return {
    compareCommit: compareTarget,
    files: Array.from(changed),
  };
}

/**
 * Main verification runner.
 */
export function runVersionBumpCheck(options = {}) {
  const baseRef = resolveComparisonRef(options);

  if (!baseRef) {
    console.warn('⚠️  Could not determine a git base ref to compare against (shallow clone or initial commit). Skipping version check.');
    return { passed: true, results: [] };
  }

  const { compareCommit, files: changedFiles } = getChangedFilesFromGit(baseRef, options.head);

  console.log(`🔍 Checking version bump requirements...`);
  console.log(`   Base ref: ${baseRef} (merge base / commit: ${compareCommit.slice(0, 10)})`);
  console.log(`   Total changed files: ${changedFiles.length}`);

  const getFileContentAtRef = (filePath) => runGit(`git show ${compareCommit}:${filePath}`);
  const getCurrentFileContent = (filePath) => {
    if (options.head) {
      return runGit(`git show ${options.head}:${filePath}`);
    }
    const fullPath = path.resolve(process.cwd(), filePath);
    if (fs.existsSync(fullPath)) {
      return fs.readFileSync(fullPath, 'utf8');
    }
    return runGit(`git show HEAD:${filePath}`);
  };

  const results = COMPONENTS.map((component) =>
    evaluateComponent({
      component,
      changedFiles,
      getFileContentAtRef,
      getCurrentFileContent,
    })
  );

  let allPassed = true;

  console.log('\n--- Component Status ---');
  for (const r of results) {
    if (!r.hasCodeChanges) {
      console.log(`⚪ ${r.component.name}: No code changes (version: ${r.currentVersion || 'N/A'})`);
      continue;
    }

    if (r.passed) {
      console.log(`✅ ${r.component.name}: ${r.reason}`);
    } else {
      allPassed = false;
      console.error(`❌ ${r.component.name}: ${r.reason}`);
      console.error(`   Changed files (${r.codeChanges.length}):`);
      for (const f of r.codeChanges.slice(0, 8)) {
        console.error(`     - ${f}`);
      }
      if (r.codeChanges.length > 8) {
        console.error(`     ... and ${r.codeChanges.length - 8} more files`);
      }
      console.error(`   👉 Please bump the version in ${r.component.versionFile} before deploying or merging.`);
    }
  }

  console.log('------------------------\n');

  if (allPassed) {
    console.log('🎉 All version bump checks passed!');
  } else {
    console.error('🚫 Version bump check failed. One or more components have code changes without a version bump.');
  }

  return { passed: allPassed, results };
}

// CLI entrypoint
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  let base = null;
  let head = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base' && args[i + 1]) {
      base = args[++i];
    } else if (args[i] === '--head' && args[i + 1]) {
      head = args[++i];
    } else if (args[i] === '--help' || args[i] === '-h') {
      console.log(`Usage: node scripts/check-version-bump.mjs [--base <git-ref>] [--head <git-ref>]`);
      process.exit(0);
    }
  }

  const { passed } = runVersionBumpCheck({ base, head });
  if (!passed) {
    process.exit(1);
  }
}
