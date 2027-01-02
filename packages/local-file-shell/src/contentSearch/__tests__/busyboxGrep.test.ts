// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LinuxContentSearchImpl } from '../impl/linux';

/** What Alpine's `grep` answers to an option it lacks. */
const BUSYBOX_GREP = `#!/bin/sh
echo "grep: unrecognized option: exclude-dir=node_modules" >&2
echo "BusyBox v1.36.1 multi-call binary." >&2
exit 1
`;

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-busybox-'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.mkdirSync(path.join(root, 'work'));
  fs.writeFileSync(path.join(root, 'bin/grep'), BUSYBOX_GREP, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'work/a.txt'), 'needle\n');
  vi.stubEnv('PATH', `${path.join(root, 'bin')}:${process.env.PATH}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { force: true, recursive: true });
});

describe('BusyBox grep', () => {
  it('searches with another engine instead of reporting no match', async () => {
    const result = await new LinuxContentSearchImpl().grep({
      pattern: 'needle',
      scope: path.join(root, 'work'),
      tool: 'grep',
    });
    expect(result).toMatchObject({ engine: 'nodejs', success: true, total_matches: 1 });
  });
});
