import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { parse } from 'yaml';

const root = new URL('../../', import.meta.url);

test('pnpm and bun read the same dependency catalog', async () => {
  const workspace = parse(await readFile(new URL('pnpm-workspace.yaml', root), 'utf8'));
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  // pnpm reads the catalog in pnpm-workspace.yaml; bun reads the top-level `catalog` in package.json.
  assert.deepEqual(manifest.catalog ?? {}, workspace.catalog ?? {});
});
