import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { probeVisitorFence, visitorFencePolicy } from './fence';
import { visitorFenceSupervisor } from './supervisor';

/**
 * The real rules on a real kernel, with a shell in the worker's place. A Linux without the needed
 * Landlock skips it, as the CLI refuses visitors there; `lh connect` on a managed cloud machine is
 * where the whole path is accepted.
 */
const supported = await probeVisitorFence();
if (process.platform === 'linux' && !supported)
  console.warn('This kernel cannot hold the visitor fence: its rules are not tested here.');

describe.runIf(supported)('visitor fence on this kernel', () => {
  let home: string;
  let root: string;

  beforeAll(() => {
    home = realpathSync(mkdtempSync(path.join(os.homedir(), '.visitor-fence-test-')));
    root = path.join(home, 'visitor');
    for (const name of ['visitor', 'shared', 'other']) mkdirSync(path.join(home, name));
    writeFileSync(path.join(home, 'shared/a.txt'), 'shared');
    writeFileSync(path.join(home, 'other/b.txt'), 'secret');
  });
  afterAll(() => rmSync(home, { force: true, recursive: true }));

  /** Runs `script` behind the fence until it ends; what it says goes to a file of its own. */
  const run = async (script: string) => {
    const policy = {
      ...visitorFencePolicy({ proxyPort: 40_001, root, sharedPaths: [path.join(home, 'shared')] }),
      argv: ['/bin/sh', '-c', `(${script}) > out.txt 2>&1; echo "exit $?" >> out.txt`],
    };
    // The input stays open: the supervisor ends everything with it. It ends by itself here, with
    // the script.
    const child = spawn('python3', ['-I', '-S', '-c', visitorFenceSupervisor], {
      stdio: ['pipe', 'ignore', 'pipe', 'ignore'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.stdin.write(`${JSON.stringify(policy)}\n`);
    await once(child, 'close');
    expect(stderr).toBe('');
    return readFileSync(path.join(root, 'out.txt'), 'utf8');
  };

  it('reads and writes its own directory, and only reads a shared one', async () => {
    expect(await run('echo mine > m.txt && cat m.txt ../shared/a.txt')).toBe(
      'mine\nsharedexit 0\n',
    );
    expect(await run('echo x > ../shared/a.txt')).not.toContain('exit 0');
    expect(readFileSync(path.join(home, 'shared/a.txt'), 'utf8')).toBe('shared');
  });

  it('opens nothing else, and connects to nothing but the proxy', async () => {
    const out = await run('cat ../other/b.txt; ls ..; cat /proc/1/cmdline');
    expect(out).not.toContain('secret');
    expect(out).not.toContain('shared');
    expect(out).not.toContain('exit 0');
    expect(
      await run(`python3 -c 'import socket; socket.create_connection(("127.0.0.1", 40002), 2)'`),
    ).toContain('PermissionError');
  });
});
