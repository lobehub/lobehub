import { afterEach, describe, expect, it, vi } from 'vitest';

import { type WorkKind, WorkQueue } from './workQueue';

const setup = () => {
  const owned = { 'agent run': 0, 'shell': 0, 'terminal': 0, 'tunnel': 0 };
  const work = new WorkQueue({
    'agent run': () => owned['agent run'],
    'shell': () => owned.shell,
    'terminal': () => owned.terminal,
    'tunnel': () => owned.tunnel,
  });
  return { owned, work };
};

describe('WorkQueue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays busy until a kept entry runs out, counted from the last time it was kept', () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    const { work } = setup();
    work.keepFor('tool session', 1000);
    vi.setSystemTime(900);
    work.keepFor('tool session', 1000);
    expect(work.count('tool session')).toBe(1);

    vi.setSystemTime(1500);
    expect(work.tryClose()).toBe(false);
    vi.setSystemTime(1900);
    expect(work.tryClose()).toBe(true);
  });

  it.each(['completion report', 'exec session', 'request'] as const)(
    'closes only after a running %s ended',
    (kind) => {
      const { work } = setup();
      const release = work.hold(kind);
      expect(work.running()).toEqual([kind]);
      expect(work.tryClose()).toBe(false);
      expect(work.closed).toBe(false);

      release();
      expect(work.tryClose()).toBe(true);
    },
  );

  it.each(['agent run', 'shell', 'terminal', 'tunnel'] as const)(
    'closes only after every live %s ended',
    (kind) => {
      const { owned, work } = setup();
      owned[kind] = 1;
      expect(work.running()).toEqual([kind]);
      expect(work.tryClose()).toBe(false);

      owned[kind] = 0;
      expect(work.tryClose()).toBe(true);
    },
  );

  it('stays busy until the last of several entries ends', () => {
    const { owned, work } = setup();
    const releases = [work.hold('request'), work.hold('request')];
    owned.shell = 2;
    const kinds: WorkKind[] = ['request', 'shell'];
    expect(work.count(...kinds)).toBe(4);
    expect(work.count('request')).toBe(2);

    releases[0]();
    releases[0]();
    owned.shell = 0;
    expect(work.count(...kinds)).toBe(1);
    expect(work.tryClose()).toBe(false);

    releases[1]();
    expect(work.tryClose()).toBe(true);
  });

  it('refuses new work while closed and takes it again once opened', async () => {
    const { work } = setup();
    expect(work.tryClose()).toBe(true);
    expect(work.tryClose()).toBe(false);
    await expect(work.run('request', async () => 'ran')).rejects.toThrow('updating or restarting');

    work.open();
    expect(await work.run('request', async () => 'ran')).toBe('ran');
  });

  it('lets go of work that failed', async () => {
    const { work } = setup();
    await expect(
      work.run('exec session', async () => {
        throw new Error('relay refused');
      }),
    ).rejects.toThrow('relay refused');
    expect(work.tryClose()).toBe(true);
  });
});
