// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostStore, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import { type Command, forgetName, nameTurn } from './command';

const command: Command = { digest: 'digest', id: 'command-1', key: 'a'.repeat(32) };

/**
 * During a deployment, servers of two versions get the same command. The last version has its names
 * in the main Redis, and the next one in that of the engine.
 */
describe('the name of a turn among servers of two versions', () => {
  let main: HostStore;
  let engine: HostStore;
  const versions = { last: () => [main], next: () => [engine], now: () => [main, engine] };
  type Version = keyof typeof versions;
  const name = (version: Version) => nameTurn(versions[version](), command, { agentId: 'agt_a' });
  beforeEach(() => {
    [main, engine] = [memoryStore(), memoryStore()];
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it.each<[Version, Version]>([
    ['last', 'now'],
    ['now', 'last'],
    ['now', 'now'],
    ['now', 'next'],
    ['next', 'now'],
  ])('is the one that %s gave, for %s', async (first, second) => {
    const given = await name(first);
    expect(given.isOwn).toBe(true);
    expect(await name(second)).toEqual({ ...given, isOwn: false });
    expect(await name(first)).toEqual({ ...given, isOwn: false });
  });

  it.each<[Version, Version]>([
    ['last', 'now'],
    ['now', 'now'],
    ['now', 'next'],
  ])('is the same for requests to %s and %s at the same time', async (first, second) => {
    const names = await Promise.all([first, second, first, second].map(name));
    // Only the last of the stores decides between two that have one each.
    expect(new Set(names.map(({ turnId }) => turnId)).size).toBe(1);
  });

  it('is still kept when one of the two is away', async () => {
    const away = { ...memoryStore(), get: fail, setNew: fail };
    for (const stores of [
      [main, away],
      [away, engine],
    ]) {
      const ask = () => nameTurn(stores, command, { agentId: 'agt_a' });
      const given = await ask();
      expect(given.isOwn).toBe(true);
      expect(await ask()).toEqual({ ...given, isOwn: false });
    }
  });

  it('is an own one as well when both are the same Redis', async () => {
    const ask = () => nameTurn([main, main], command, { agentId: 'agt_a' });
    const given = await ask();
    expect(given.isOwn).toBe(true);
    expect(await ask()).toEqual({ ...given, isOwn: false });
  });

  it('is given up in both', async () => {
    const given = await name('now');
    await forgetName(versions.now(), command);
    for (const version of ['last', 'next'] as const)
      expect((await name(version)).isOwn, given.turnId).toBe(true);
  });
});

const fail = () => Promise.reject(new Error('away'));
