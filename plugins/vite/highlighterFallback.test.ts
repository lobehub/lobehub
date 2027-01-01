import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { guardHighlighterInit } from './highlighterFallback';

// The editor's own copy: the one whose failed import takes the page down.
const editorPackage = path.resolve(
  import.meta.dirname,
  '../../node_modules/@lobehub/editor/package.json',
);
const entry = createRequire(realpathSync(editorPackage)).resolve('@pierre/highlights');

/** Runs the guarded entry as a module of its own and prints which languages it supports. */
const runGuardedEntry = (setup = '') => {
  const code = guardHighlighterInit(readFileSync(entry, 'utf8'))!.replaceAll(
    '"./',
    `"${pathToFileURL(`${path.dirname(entry)}/`).href}`,
  );
  const print = `console.log(['javascript', 'not-a-language'].map((id) => isLanguageAvailable(id)).join());`;

  return spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `${setup}\n${code}\n;${print}`],
    { encoding: 'utf8' },
  );
};

describe('guardHighlighterInit', () => {
  it('changes nothing where the highlighter starts', () => {
    const { stderr, stdout } = runGuardedEntry();

    expect(stdout.trim()).toBe('true,false');
    expect(stderr).toBe('');
  });

  it('loads with every language unsupported where the browser refuses to compile', () => {
    const { status, stderr, stdout } = runGuardedEntry(
      `WebAssembly.Module = class { constructor() { throw new RangeError('disallowed on the main thread'); } };`,
    );

    expect(status).toBe(0);
    expect(stdout.trim()).toBe('false,false');
    expect(stderr).toContain('Syntax highlighting is off in this browser');
  });

  it('reports an entry it does not recognise', () => {
    expect(guardHighlighterInit('export const a = 1;')).toBeUndefined();
  });
});
