import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { checkCodexAccountRouting, readDefaultCodexIdentity } from '../codexAccountRouting';

const signedIn = (externalAccountId: string) => async () => ({ externalAccountId });
const pinned = {
  candidates: [{ externalAccountId: 'seat-a', name: 'a@example.com' }],
  mode: 'pinned' as const,
};

describe('checkCodexAccountRouting', () => {
  it('runs without routing', async () => {
    expect(await checkCodexAccountRouting(undefined, { readIdentity: signedIn('x') })).toEqual({
      kind: 'spawn',
      unsetEnv: [],
    });
  });

  it('runs a pinned account the device is signed in to, without inherited API keys', async () => {
    // An inherited key would outrank `auth.json` and spend another credential.
    expect(await checkCodexAccountRouting(pinned, { readIdentity: signedIn('seat-a') })).toEqual({
      kind: 'spawn',
      unsetEnv: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
    });
  });

  it('rejects a pinned account when the device holds another login, naming the account', async () => {
    const result = await checkCodexAccountRouting(pinned, { readIdentity: signedIn('seat-b') });
    expect(result).toMatchObject({ kind: 'reject' });
    expect(result.kind === 'reject' && result.reason).toContain('a@example.com');
    // …and the login it holds instead, so the reader knows what to change.
    expect(result.kind === 'reject' && result.reason).toContain('signed in to seat-b');
  });

  it('rejects a pinned account when the device has no Codex login or it cannot be read', async () => {
    expect(
      await checkCodexAccountRouting(pinned, { readIdentity: async () => null }),
    ).toMatchObject({
      kind: 'reject',
    });
    expect(
      await checkCodexAccountRouting(pinned, {
        readIdentity: async () => {
          throw new Error('EACCES');
        },
      }),
    ).toMatchObject({ kind: 'reject' });
  });

  it('keeps the device login for balanced routing it holds none of', async () => {
    expect(
      await checkCodexAccountRouting(
        { candidates: [{ externalAccountId: 'seat-a' }], mode: 'balanced' },
        { readIdentity: signedIn('seat-b') },
      ),
    ).toMatchObject({ kind: 'spawn' });
  });
});

describe('readDefaultCodexIdentity', () => {
  let home: string | undefined;
  afterAll(async () => {
    if (home) await rm(home, { force: true, recursive: true });
  });

  it('reads the login of the inherited CODEX_HOME', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'codex-routing-'));
    await writeFile(
      path.join(home, 'auth.json'),
      JSON.stringify({ tokens: { account_id: 'acc-1' } }),
    );
    expect(await readDefaultCodexIdentity({ CODEX_HOME: home })).toMatchObject({
      externalAccountId: 'acc-1',
    });
    expect(await readDefaultCodexIdentity({ CODEX_HOME: path.join(home, 'missing') })).toBeNull();
  });
});
