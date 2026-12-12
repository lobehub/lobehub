import { execSync } from 'node:child_process';
import path from 'node:path';

import { describe, it } from 'vitest';

const PKG_ROOT = path.join(__dirname, '..');

describe('generate-sdk', () => {
  it('src/generated stays in sync with openapi.yml', () => {
    // Drift check: runs the generator in --check mode as a subprocess (the
    // same command the release workflow uses), so committed output failing to
    // match the spec fails this test with the generator's own diagnostics.
    // On PRs, Test Packages runs in affected mode (`.github/scripts/ci-scope.mjs`)
    // and runs this test only when `@lobehub/sdk` or a package it depends on
    // changed. The `@lobechat/openapi` devDependency makes any `openapi.yml`
    // change select it, so a route or schema change that regenerates the spec
    // must commit the regenerated SDK in the same PR.
    try {
      execSync('bun scripts/generate-sdk.ts --check', {
        cwd: PKG_ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      const execError = error as { stderr?: string; stdout?: string };
      throw new Error(
        `src/generated is out of date. Run \`bun generate\` in packages/sdk and commit the result.\n${execError.stderr ?? ''}${execError.stdout ?? ''}`,
        { cause: error },
      );
    }
  }, 120_000);
});
