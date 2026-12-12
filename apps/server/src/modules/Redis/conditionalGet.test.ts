import { describe, expect, it, vi } from 'vitest';

import { getManyIfChanged, hashRedisValue } from './conditionalGet';
import { runConditionalGetScript, scriptRejection } from './conditionalGet.fake';

const createClient = (entries: Record<string, string>) => {
  const values = new Map(Object.entries(entries));
  const expire = vi.fn(async (_key: string, _seconds: number) => 1);
  const pipelineExpire = vi.fn();
  return {
    expire,
    pipelineExpire,
    values,
    eval: vi.fn(async (_script: string, numkeys: number, ...args: (string | number)[]) =>
      runConditionalGetScript(values, numkeys, args, expire),
    ),
    mget: vi.fn(async (...keys: string[]) => keys.map((key) => values.get(key) ?? null)),
    pipeline: () => {
      const pipe = {
        exec: async () => [],
        expire: (key: string, seconds: number) => {
          pipelineExpire(key, seconds);
          return pipe;
        },
      };
      return pipe;
    },
  };
};

describe('getManyIfChanged', () => {
  it('sends only the values that differ from the known hashes', async () => {
    const client = createClient({ changed: 'new', same: 'kept' });

    const response = await getManyIfChanged(client, [
      { key: 'same', knownHash: hashRedisValue('kept') },
      { key: 'changed', knownHash: hashRedisValue('old') },
      { key: 'fresh' },
    ]);

    expect(response).toEqual({
      degraded: false,
      results: [
        { hash: hashRedisValue('kept'), status: 'unchanged' },
        { hash: hashRedisValue('new'), status: 'changed', value: 'new' },
        { status: 'missing' },
      ],
    });
  });

  it('renews existing keys only when asked to', async () => {
    const client = createClient({ a: '1' });

    await getManyIfChanged(client, [{ key: 'a' }, { key: 'gone' }]);
    expect(client.expire).not.toHaveBeenCalled();

    await getManyIfChanged(client, [{ key: 'a' }, { key: 'gone' }], { expireSeconds: 60 });
    expect(client.expire.mock.calls).toEqual([['a', 60]]);
  });

  it('falls back to MGET and renews the found keys when Redis refuses the script', async () => {
    const client = createClient({ a: 'value' });
    client.eval.mockRejectedValueOnce(scriptRejection());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const response = await getManyIfChanged(
      client,
      [{ key: 'a', knownHash: hashRedisValue('value') }, { key: 'gone' }],
      { expireSeconds: 60 },
    );

    expect(response).toEqual({
      degraded: true,
      results: [
        { hash: hashRedisValue('value'), status: 'changed', value: 'value' },
        { status: 'missing' },
      ],
    });
    expect(client.pipelineExpire.mock.calls).toEqual([['a', 60]]);
    warn.mockRestore();
  });

  it('propagates a transport failure instead of waiting on a second command', async () => {
    const client = createClient({ a: 'value' });
    client.eval.mockRejectedValueOnce(new Error('Command timed out'));

    await expect(getManyIfChanged(client, [{ key: 'a' }])).rejects.toThrow('Command timed out');
    expect(client.mget).not.toHaveBeenCalled();
  });

  it('does not contact Redis for an empty request', async () => {
    const client = createClient({});

    expect(await getManyIfChanged(client, [])).toEqual({ degraded: false, results: [] });
    expect(client.eval).not.toHaveBeenCalled();
  });
});
