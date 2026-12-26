import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { fetchesThroughProxy, probeVisitorFence, visitorFenceLimits } from './fence';
import { visitorFenceSupervisor } from './supervisor';

const GIB = 1024 ** 3;

describe('visitor fence', () => {
  it('leaves the owner most of a small machine and caps a visitor on a large one', () => {
    expect(visitorFenceLimits(2 * GIB).memory).toBe(768 * 1024 ** 2);
    expect(visitorFenceLimits(6 * GIB).memory).toBe(1.5 * GIB);
    expect(visitorFenceLimits(64 * GIB).memory).toBe(2 * GIB);
  });

  // The supervisor is text to this bundle, so nothing else would notice a broken line in it.
  it('ships a supervisor Python can read', () => {
    const { error, status, stderr } = spawnSync(
      'python3',
      ['-I', '-c', 'import sys; compile(sys.stdin.read(), "supervisor", "exec")'],
      { encoding: 'utf8', input: visitorFenceSupervisor },
    );
    if (error) return; // No Python here.
    expect(stderr).toBe('');
    expect(status).toBe(0);
  });

  it('needs a Node whose fetch follows the proxy', () => {
    expect(['22.21.0', '24.0.0', '26.15.1'].every(fetchesThroughProxy)).toBe(true);
    expect(['22.15.0', '22.20.0', '23.11.0'].some(fetchesThroughProxy)).toBe(false);
  });

  it('answers whether this machine can hold it, and only Linux can', async () => {
    const supported = await probeVisitorFence();
    if (process.platform === 'linux') expect(typeof supported).toBe('boolean');
    else expect(supported).toBe(false);
  });
});
