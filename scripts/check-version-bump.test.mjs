import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVersion,
  compareSemver,
  COMPONENTS,
  evaluateComponent,
} from './check-version-bump.mjs';

describe('Version Parser & Semver Comparison', () => {
  it('parses standard semver versions', () => {
    const v = parseVersion('1.2.3');
    assert.deepEqual(v, {
      raw: '1.2.3',
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: null,
      build: null,
      isFallback: false,
    });
  });

  it('parses Flutter version with build number', () => {
    const v = parseVersion('1.0.0+42');
    assert.deepEqual(v, {
      raw: '1.0.0+42',
      major: 1,
      minor: 0,
      patch: 0,
      prerelease: null,
      build: '42',
      isFallback: false,
    });
  });

  it('parses prerelease version', () => {
    const v = parseVersion('0.2.0-beta.1');
    assert.equal(v.major, 0);
    assert.equal(v.minor, 2);
    assert.equal(v.patch, 0);
    assert.equal(v.prerelease, 'beta.1');
  });

  it('correctly compares semver versions', () => {
    assert.equal(compareSemver('0.1.1', '0.1.0'), 1);
    assert.equal(compareSemver('1.0.0', '0.9.9'), 1);
    assert.equal(compareSemver('0.2.0', '0.1.9'), 1);
    assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
    assert.equal(compareSemver('0.1.0', '0.1.1'), -1);
  });

  it('correctly compares Flutter build numbers', () => {
    assert.equal(compareSemver('1.0.0+2', '1.0.0+1'), 1);
    assert.equal(compareSemver('1.0.0+10', '1.0.0+2'), 1);
    assert.equal(compareSemver('1.0.0+1', '1.0.0+1'), 0);
    assert.equal(compareSemver('1.0.0+1', '1.0.0+2'), -1);
    assert.equal(compareSemver('1.0.1+1', '1.0.0+99'), 1);
  });
});

describe('Component Code File Detection', () => {
  const [frontend, backend, flutter, rust_api] = COMPONENTS;

  it('detects frontend code changes and ignores non-code files', () => {
    assert.equal(frontend.isCodeFile('frontend/src/features/settings/page.tsx'), true);
    assert.equal(frontend.isCodeFile('frontend/src/components/button.tsx'), true);
    assert.equal(frontend.isCodeFile('frontend/vite.config.ts'), true);
    assert.equal(frontend.isCodeFile('frontend/tsconfig.json'), true);

    // Ignored files
    assert.equal(frontend.isCodeFile('frontend/package.json'), false);
    assert.equal(frontend.isCodeFile('frontend/pnpm-lock.yaml'), false);
    assert.equal(frontend.isCodeFile('frontend/README.md'), false);
    assert.equal(frontend.isCodeFile('frontend/.mcp.json'), false);
    assert.equal(frontend.isCodeFile('frontend/dist/assets/index.js'), false);
    assert.equal(frontend.isCodeFile('backend/app/main.py'), false);
  });

  it('detects backend code changes and ignores non-code files', () => {
    assert.equal(backend.isCodeFile('backend/app/main.py'), true);
    assert.equal(backend.isCodeFile('backend/app/models.py'), true);
    assert.equal(backend.isCodeFile('backend/requirements.txt'), true);
    assert.equal(backend.isCodeFile('backend/Dockerfile'), true);
    assert.equal(backend.isCodeFile('backend/tests/test_api.py'), true);

    // Ignored files
    assert.equal(backend.isCodeFile('backend/README.md'), false);
    assert.equal(backend.isCodeFile('backend/.env.example'), false);
    assert.equal(backend.isCodeFile('backend/data/test.csv'), false);
    assert.equal(backend.isCodeFile('frontend/src/main.tsx'), false);
  });

  it('detects flutter code changes and ignores non-code files', () => {
    assert.equal(flutter.isCodeFile('lib/screens/home.dart'), true);
    assert.equal(flutter.isCodeFile('test/widget_test.dart'), true);
    assert.equal(flutter.isCodeFile('assets/logo.png'), true);

    // Ignored files
    assert.equal(flutter.isCodeFile('pubspec.yaml'), false);
    assert.equal(flutter.isCodeFile('pubspec.lock'), false);
    assert.equal(flutter.isCodeFile('README.md'), false);
    assert.equal(flutter.isCodeFile('frontend/src/main.tsx'), false);
  });

  it('detects rust_api code changes and ignores non-code files', () => {
    assert.equal(rust_api.isCodeFile('rust_api/src/main.rs'), true);
    assert.equal(rust_api.isCodeFile('rust_api/src/routes/auth.rs'), true);
    assert.equal(rust_api.isCodeFile('rust_api/tests/auth_test.rs'), true);
    assert.equal(rust_api.isCodeFile('rust_api/Dockerfile'), true);

    // Ignored files
    assert.equal(rust_api.isCodeFile('rust_api/README.md'), false);
    assert.equal(rust_api.isCodeFile('rust_api/.env.example'), false);
    assert.equal(rust_api.isCodeFile('rust_api/target/debug/rust_api'), false);
    assert.equal(rust_api.isCodeFile('rust_api/data/rook_replica.db'), false);
  });
});

describe('evaluateComponent Scenarios', () => {
  const [frontend] = COMPONENTS;

  it('passes when no code files changed', () => {
    const res = evaluateComponent({
      component: frontend,
      changedFiles: ['README.md', 'docs/guide.md', 'frontend/README.md'],
      getFileContentAtRef: () => JSON.stringify({ version: '0.1.0' }),
      getCurrentFileContent: () => JSON.stringify({ version: '0.1.0' }),
    });

    assert.equal(res.hasCodeChanges, false);
    assert.equal(res.passed, true);
  });

  it('fails when code changed but version was not bumped', () => {
    const res = evaluateComponent({
      component: frontend,
      changedFiles: ['frontend/src/app.tsx'],
      getFileContentAtRef: () => JSON.stringify({ version: '0.1.0' }),
      getCurrentFileContent: () => JSON.stringify({ version: '0.1.0' }),
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, false);
    assert.match(res.reason, /unchanged/);
  });

  it('passes when code changed and version was bumped', () => {
    const res = evaluateComponent({
      component: frontend,
      changedFiles: ['frontend/src/app.tsx', 'frontend/package.json'],
      getFileContentAtRef: () => JSON.stringify({ version: '0.1.0' }),
      getCurrentFileContent: () => JSON.stringify({ version: '0.1.1' }),
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, true);
    assert.match(res.reason, /successfully bumped/);
  });

  it('fails when version was downgraded', () => {
    const res = evaluateComponent({
      component: frontend,
      changedFiles: ['frontend/src/app.tsx'],
      getFileContentAtRef: () => JSON.stringify({ version: '0.2.0' }),
      getCurrentFileContent: () => JSON.stringify({ version: '0.1.9' }),
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, false);
    assert.match(res.reason, /downgraded/);
  });

  it('passes when a new component has an initial version', () => {
    const res = evaluateComponent({
      component: frontend,
      changedFiles: ['frontend/src/app.tsx'],
      getFileContentAtRef: () => null, // did not exist in base
      getCurrentFileContent: () => JSON.stringify({ version: '0.1.0' }),
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, true);
    assert.match(res.reason, /New component initial version/);
  });

  it('fails backend when backend code changed without bump', () => {
    const [, backend] = COMPONENTS;
    const res = evaluateComponent({
      component: backend,
      changedFiles: ['backend/app/main.py', 'backend/app/models.py'],
      getFileContentAtRef: () => 'app = FastAPI(title="Rook API", version="1.0.0")',
      getCurrentFileContent: () => 'app = FastAPI(title="Rook API", version="1.0.0")',
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, false);
    assert.match(res.reason, /remains 1.0.0/);
  });

  it('passes backend when version bumped', () => {
    const [, backend] = COMPONENTS;
    const res = evaluateComponent({
      component: backend,
      changedFiles: ['backend/app/main.py', 'backend/app/models.py'],
      getFileContentAtRef: () => 'app = FastAPI(title="Rook API", version="1.0.0")',
      getCurrentFileContent: () => 'app = FastAPI(title="Rook API", version="1.0.1")',
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, true);
    assert.match(res.reason, /successfully bumped from 1.0.0 to 1.0.1/);
  });

  it('fails flutter when flutter code changed without bump', () => {
    const [, , flutter] = COMPONENTS;
    const res = evaluateComponent({
      component: flutter,
      changedFiles: ['lib/main.dart'],
      getFileContentAtRef: () => 'version: 1.0.0+1\n',
      getCurrentFileContent: () => 'version: 1.0.0+1\n',
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, false);
    assert.match(res.reason, /remains 1.0.0\+1/);
  });

  it('passes flutter when build number bumped', () => {
    const [, , flutter] = COMPONENTS;
    const res = evaluateComponent({
      component: flutter,
      changedFiles: ['lib/main.dart', 'pubspec.yaml'],
      getFileContentAtRef: () => 'version: 1.0.0+1\n',
      getCurrentFileContent: () => 'version: 1.0.0+2\n',
    });

    assert.equal(res.hasCodeChanges, true);
    assert.equal(res.passed, true);
    assert.match(res.reason, /successfully bumped from 1.0.0\+1 to 1.0.0\+2/);
  });
});
