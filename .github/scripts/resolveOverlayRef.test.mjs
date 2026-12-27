import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('./resolveOverlayRef.mjs', import.meta.url));

const resolve = async (body) => {
  const { stdout } = await exec(process.execPath, [script], {
    env: { ...process.env, PR_BODY: body },
  });
  return stdout;
};

test('returns the pinned overlay branch', async () => {
  assert.equal(
    await resolve('before\n<!-- overlay-ref: fix/lexical-editor-046 -->\nafter'),
    'fix/lexical-editor-046',
  );
});

test('returns an empty ref without a marker', async () => {
  assert.equal(await resolve('ordinary pull request body'), '');
});

test('accepts only git-ref-safe characters', async () => {
  assert.equal(await resolve('<!-- overlay-ref: fix/$(touch injected) -->'), '');
  assert.equal(await resolve('<!-- overlay-ref: -help -->'), '');
});

test('rejects ambiguous duplicate markers', async () => {
  await assert.rejects(
    exec(process.execPath, [script], {
      env: {
        ...process.env,
        PR_BODY: '<!-- overlay-ref: one -->\n<!-- overlay-ref: two -->',
      },
    }),
    /more than one overlay-ref marker/,
  );
});
