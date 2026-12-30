import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadPty, setPtyModulePath } from './pty';

describe('loadPty', () => {
  afterEach(() => setPtyModulePath(undefined));

  it('loads node-pty from the path the host app passes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lh-pty-'));
    try {
      const file = path.join(dir, 'index.js');
      writeFileSync(file, 'exports.spawn = () => "from-host";');
      setPtyModulePath(file);

      const pty = await loadPty();
      expect((pty.spawn as unknown as () => string)()).toBe('from-host');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
