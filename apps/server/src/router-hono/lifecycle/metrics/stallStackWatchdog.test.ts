import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { type StallStack, startStallStackWatchdog } from './stallStackWatchdog';

function blockTheMainThreadForAWhile(ms: number) {
  const until = Date.now() + ms;
  let spins = 0;
  while (Date.now() < until) spins += 1;
  return spins;
}

describe('startStallStackWatchdog', () => {
  it('captures the stack of the function blocking the main thread', async () => {
    const stacks: StallStack[] = [];
    const warnings: string[] = [];
    const watchdog = startStallStackWatchdog({
      onStack: (stack) => stacks.push(stack),
      thresholdMs: 300,
      warn: (message) => warnings.push(message),
    });
    // Let the worker start and see the counter move.
    await new Promise((resolve) => setTimeout(resolve, 1000));

    blockTheMainThreadForAWhile(2000);

    await vi.waitFor(() => expect(stacks.length + warnings.length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    await watchdog.stop();

    expect(warnings).toEqual([]);
    expect(stacks).toHaveLength(1);
    expect(stacks[0].blockedMs).toBeGreaterThanOrEqual(300);
    expect(stacks[0].frames[0]).toMatch(
      /^blockTheMainThreadForAWhile \S*stallStackWatchdog\.test\.ts:\d+:\d+$/,
    );
    expect(stacks[0].stalledSince).toBeLessThanOrEqual(Date.now());
  }, 15_000);

  it('does not keep an otherwise idle process alive', () => {
    // A fresh process: the watchdog is its only resource once the 1 s timer (which lets the worker
    // come online) fires, so the process has to exit by itself.
    const script = `
      const { startStallStackWatchdog } = require(${JSON.stringify(
        fileURLToPath(new URL('stallStackWatchdog.ts', import.meta.url)),
      )});
      startStallStackWatchdog({
        onStack: () => {},
        thresholdMs: 5000,
        warn: (message) => console.log('WARN ' + message),
      });
      setTimeout(() => console.log('idle'), 1000);
    `;
    const child = spawnSync(process.execPath, ['--no-warnings', '-e', script], {
      encoding: 'utf8',
      timeout: 8000,
    });

    expect(child.error).toBeUndefined();
    expect(child.stdout.trim()).toBe('idle');
    expect(child.status).toBe(0);
  }, 15_000);
});
