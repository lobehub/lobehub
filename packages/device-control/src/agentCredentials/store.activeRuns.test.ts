import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_CREDENTIAL_RUN_DIR_ENV, trackAgentCredentialRun } from './runLease';
import { resolveAgentCredentialSpawnEnv } from './spawnEnv';
import {
  ANTIGRAVITY_CREDENTIAL_REMOVED_REASON,
  ANTIGRAVITY_CREDENTIAL_REPLACED_REASON,
  CODEX_CREDENTIAL_REPLACED_REASON,
  installAgentCredential,
  removeAgentCredential,
} from './store';

const jwt = (payload: Record<string, unknown>) =>
  `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

/** A ChatGPT login as Codex writes it, `refresh` standing for a renewal. */
const chatgptAuth = (user: string, refresh = 'r1', accountId = 'acct-team') =>
  JSON.stringify({
    tokens: {
      access_token: `access-${user}-${refresh}`,
      account_id: accountId,
      id_token: jwt({ sub: user }),
      refresh_token: `refresh-${user}-${refresh}`,
    },
  });

const codexParams = (authJson: string) => ({
  provider: 'codex',
  secret: { authJson, type: 'codex-auth-json' },
});

let tempDir: string;
let rootDir: string;
const runStop = { forceMs: 500, graceMs: 2000, pollMs: 10 };
const options = () => ({ rootDir, runStop });
const authFile = () => path.join(rootDir, 'codex', 'home', 'auth.json');
const releases: Array<() => void> = [];

/** The env a gateway run on the installed Codex credential is spawned with. */
const codexRunEnv = async () => {
  const spawnEnv = await resolveAgentCredentialSpawnEnv('codex', {
    homeDir: tempDir,
    inheritedEnv: {},
    rootDir,
  });
  if (spawnEnv.kind !== 'spawn') throw new Error(`expected a spawn env, got ${spawnEnv.kind}`);
  return spawnEnv.env;
};

/**
 * A Codex run as `lh hetero exec` holds it: leased while the agent runs. On a
 * stop request it behaves like the real race: the agent renews the login it
 * started on and writes it back before exiting.
 */
const startRun = async (writesBackOnStop: string) => {
  const stops: string[] = [];
  const lease = trackAgentCredentialRun({
    env: await codexRunEnv(),
    heartbeatMs: 10,
    onStop: (reason) => {
      stops.push(reason);
      void writeFile(authFile(), writesBackOnStop).then(() => lease.release());
    },
  });
  releases.push(lease.release);
  return stops;
};

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'lh-agent-cred-runs-'));
  rootDir = path.join(tempDir, 'agent-credentials');
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await rm(tempDir, { force: true, recursive: true });
});

describe('installAgentCredential with Codex runs on the previous login', () => {
  it('stops a run on the replaced account and keeps the new login it wrote over', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    // The run renews account A while account B is being installed.
    const stops = await startRun(chatgptAuth('user-a', 'r2'));

    const result = await installAgentCredential(codexParams(chatgptAuth('user-b')), options());

    expect(result).toEqual({ installed: true, provider: 'codex', stoppedRuns: 1 });
    expect(stops).toEqual([CODEX_CREDENTIAL_REPLACED_REASON]);
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-b'));
    // The stopped run's lease and stop request are cleaned up.
    expect(await readdir(path.join(rootDir, 'codex', 'runs'))).toEqual([]);
  });

  it('treats another user in the same ChatGPT account as a different login', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    const stops = await startRun(chatgptAuth('user-a', 'r2'));

    await installAgentCredential(codexParams(chatgptAuth('user-c')), options());

    expect(stops).toHaveLength(1);
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-c'));
  });

  it('stops a run that outlived the removal of its login', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    const stops = await startRun(chatgptAuth('user-a', 'r2'));
    await removeAgentCredential({ provider: 'codex' }, options());

    await installAgentCredential(codexParams(chatgptAuth('user-b')), options());

    expect(stops).toHaveLength(1);
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-b'));
  });

  it('leaves runs alone when the same login is reinstalled', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    const stops = await startRun(chatgptAuth('user-a', 'r2'));

    await installAgentCredential(codexParams(chatgptAuth('user-a', 'r3')), options());

    expect(stops).toEqual([]);
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-a', 'r3'));
  });

  it('stops runs when the previous login cannot be identified', async () => {
    await installAgentCredential(
      codexParams(JSON.stringify({ tokens: { access_token: 'opaque' } })),
      options(),
    );
    const stops = await startRun(JSON.stringify({ tokens: { access_token: 'opaque-2' } }));

    await installAgentCredential(codexParams(chatgptAuth('user-b')), options());

    expect(stops).toHaveLength(1);
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-b'));
  });

  it('keeps the previous login when a run on it cannot be stopped', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    const lease = trackAgentCredentialRun({
      env: await codexRunEnv(),
      heartbeatMs: 10,
      // Ignores the request; the test process itself must never be killed, so
      // the forced stop targets a pid that cannot be signalled.
      onStop: () => {},
      pid: process.pid,
    });
    releases.push(lease.release);

    const error = await installAgentCredential(codexParams(chatgptAuth('user-b')), {
      rootDir,
      runStop: { ...runStop, forceMs: 50, graceMs: 50, killRun: async () => {} },
    }).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('did not stop');
    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-a'));
    // The login was kept, so the run must not later report it as replaced.
    expect(await readdir(path.join(rootDir, 'codex', 'runs'))).toEqual([`${process.pid}.json`]);
  });

  it('lets the later of two overlapping replacements win', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    // The run takes a while to stop, so both replacements wait on it.
    const lease = trackAgentCredentialRun({
      env: await codexRunEnv(),
      heartbeatMs: 10,
      onStop: () => {
        setTimeout(() => {
          void writeFile(authFile(), chatgptAuth('user-a', 'r2')).then(() => lease.release());
        }, 100);
      },
    });
    releases.push(lease.release);

    // B notices the run is gone only after C has finished, so B resumes last.
    const toB = installAgentCredential(codexParams(chatgptAuth('user-b')), {
      rootDir,
      runStop: { ...runStop, pollMs: 300 },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const toC = installAgentCredential(codexParams(chatgptAuth('user-c')), options());
    await Promise.all([toB, toC]);

    expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-c'));
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses the replacement when the leases cannot be listed',
    async () => {
      await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
      const runs = path.join(rootDir, 'codex', 'runs');
      // Searchable but not readable: listing the leases fails.
      await chmod(runs, 0o300);
      try {
        await expect(
          installAgentCredential(codexParams(chatgptAuth('user-b')), options()),
        ).rejects.toThrow();
      } finally {
        await chmod(runs, 0o700);
      }
      expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-a'));
    },
  );

  it('holds back a run that leases while the replacement is in progress', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
    let lateRunReads: string | undefined;
    const lease = trackAgentCredentialRun({
      env: await codexRunEnv(),
      heartbeatMs: 10,
      onStop: () => {
        // A new run is dispatched while the old one writes account A back.
        void (async () => {
          const late = trackAgentCredentialRun({
            env: await codexRunEnv(),
            heartbeatMs: 10,
            onStop: () => {},
          });
          releases.push(late.release);
          await writeFile(authFile(), chatgptAuth('user-a', 'r2'));
          lease.release();
          await late.admitted;
          lateRunReads = await readFile(authFile(), 'utf8');
        })();
      },
    });
    releases.push(lease.release);

    await installAgentCredential(codexParams(chatgptAuth('user-b')), options());

    // Admitted only after the installer restored B, so it never starts on A.
    await vi.waitFor(() => expect(lateRunReads).toBe(chatgptAuth('user-b')));
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses the replacement when a lease cannot be inspected',
    async () => {
      await installAgentCredential(codexParams(chatgptAuth('user-a')), options());
      const runs = path.join(rootDir, 'codex', 'runs');
      await startRun(chatgptAuth('user-a', 'r2'));
      // Listable but not searchable: the lease is seen yet cannot be stat'ed.
      await chmod(runs, 0o600);
      try {
        await expect(
          installAgentCredential(codexParams(chatgptAuth('user-b')), options()),
        ).rejects.toThrow();
      } finally {
        await chmod(runs, 0o700);
      }
      expect(await readFile(authFile(), 'utf8')).toBe(chatgptAuth('user-a'));
    },
  );

  it('gives each run the lease directory in its spawn env', async () => {
    await installAgentCredential(codexParams(chatgptAuth('user-a')), options());

    expect((await codexRunEnv())[AGENT_CREDENTIAL_RUN_DIR_ENV]).toBe(
      path.join(rootDir, 'codex', 'runs'),
    );
  });
});

const agyTokenJson = (email: string | undefined, refresh: string, access = `access-${refresh}`) =>
  JSON.stringify({
    auth_method: 'consumer',
    ...(email ? { id_token_email: email } : {}),
    token: {
      access_token: access,
      expiry: '2099-01-01T00:00:00Z',
      refresh_token: refresh,
      token_type: 'Bearer',
    },
  });

const agyParams = (tokenJson: string) => ({
  provider: 'antigravity',
  secret: { tokenJson, type: 'antigravity-oauth-token' },
});

describe('installAgentCredential and removeAgentCredential with Antigravity runs', () => {
  const agyOptions = () => ({ homeDir: tempDir, rootDir, runStop });
  const agyTokenFile = () =>
    path.join(tempDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

  const agyRunEnv = async () => {
    const spawnEnv = await resolveAgentCredentialSpawnEnv('antigravity', {
      homeDir: tempDir,
      inheritedEnv: {},
      rootDir,
    });
    if (spawnEnv.kind !== 'spawn') throw new Error(`expected a spawn env, got ${spawnEnv.kind}`);
    return spawnEnv.env;
  };

  const startAgyRun = async (writesBackOnStop: string) => {
    const stops: string[] = [];
    const lease = trackAgentCredentialRun({
      env: await agyRunEnv(),
      heartbeatMs: 10,
      onStop: (reason) => {
        stops.push(reason);
        void writeFile(agyTokenFile(), writesBackOnStop).then(() => lease.release());
      },
    });
    releases.push(lease.release);
    return stops;
  };

  it('stops a run on the replaced email login and restores the new token it wrote over', async () => {
    await installAgentCredential(agyParams(agyTokenJson('user-a@example.com', 'r1')), agyOptions());
    const stops = await startAgyRun(agyTokenJson('user-a@example.com', 'r2'));

    const result = await installAgentCredential(
      agyParams(agyTokenJson('user-b@example.com', 'r-b')),
      agyOptions(),
    );

    expect(result).toEqual({ installed: true, provider: 'antigravity', stoppedRuns: 1 });
    expect(stops).toEqual([ANTIGRAVITY_CREDENTIAL_REPLACED_REASON]);
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(agyTokenJson('user-b@example.com', 'r-b'));
    expect(await readdir(path.join(rootDir, 'antigravity', 'runs'))).toEqual([]);
  });

  it('treats case-insensitive email match as the same login and leaves runs alone', async () => {
    await installAgentCredential(agyParams(agyTokenJson('User-A@Example.com', 'r1')), agyOptions());
    const stops = await startAgyRun(agyTokenJson('user-a@example.com', 'r2'));

    await installAgentCredential(agyParams(agyTokenJson('user-a@example.com', 'r3')), agyOptions());

    expect(stops).toEqual([]);
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(agyTokenJson('user-a@example.com', 'r3'));
  });

  it('falls back to refresh_token hash identity when id_token_email is absent', async () => {
    await installAgentCredential(agyParams(agyTokenJson(undefined, 'refresh-a')), agyOptions());
    const stops = await startAgyRun(agyTokenJson(undefined, 'refresh-a', 'access-new'));

    // Same refresh_token: leaves run alone.
    await installAgentCredential(
      agyParams(agyTokenJson(undefined, 'refresh-a', 'access-reinstalled')),
      agyOptions(),
    );
    expect(stops).toEqual([]);

    // Different refresh_token: stops run.
    const result = await installAgentCredential(
      agyParams(agyTokenJson(undefined, 'refresh-b')),
      agyOptions(),
    );
    expect(result).toEqual({ installed: true, provider: 'antigravity', stoppedRuns: 1 });
    expect(stops).toEqual([ANTIGRAVITY_CREDENTIAL_REPLACED_REASON]);
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(agyTokenJson(undefined, 'refresh-b'));
  });

  it('keeps the previous login when a run cannot be stopped', async () => {
    const initial = agyTokenJson('user-a@example.com', 'r1');
    await installAgentCredential(agyParams(initial), agyOptions());
    const lease = trackAgentCredentialRun({
      env: await agyRunEnv(),
      heartbeatMs: 10,
      onStop: () => {},
      pid: process.pid,
    });
    releases.push(lease.release);

    const error = await installAgentCredential(
      agyParams(agyTokenJson('user-b@example.com', 'r2')),
      {
        homeDir: tempDir,
        rootDir,
        runStop: { ...runStop, forceMs: 50, graceMs: 50, killRun: async () => {} },
      },
    ).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('did not stop');
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(initial);
  });

  it('stops active Antigravity runs on removeAgentCredential before deleting the token', async () => {
    await installAgentCredential(agyParams(agyTokenJson('user-a@example.com', 'r1')), agyOptions());
    const stops = await startAgyRun(agyTokenJson('user-a@example.com', 'r2'));

    const result = await removeAgentCredential({ provider: 'antigravity' }, agyOptions());

    expect(result).toEqual({ removed: true });
    expect(stops).toEqual([ANTIGRAVITY_CREDENTIAL_REMOVED_REASON]);
    await expect(readFile(agyTokenFile(), 'utf8')).rejects.toThrow();
  });
});
