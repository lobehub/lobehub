import { randomBytes } from 'node:crypto';
import os from 'node:os';

import { ClientSession, StatusCode } from 'boxide';
import { describe, expect, it, vi } from 'vitest';

import { createDeviceRbepServer } from './execRelay';
import {
  BufferSecretMasker,
  buildHandExecEnv,
  createCachedRunEnvResolver,
  decodeRunEnvRequest,
  encodeRunEnvRequest,
  RUN_ENV_EXTENSION,
} from './execRunEnv';

const createWiredRbepPair = async (
  resolveRunEnv: Parameters<typeof createDeviceRbepServer>[0]['resolveRunEnv'],
) => {
  const token = randomBytes(16);
  const server = createDeviceRbepServer({
    checkToken: (received) => Buffer.from(received).equals(token),
    resolveRunEnv,
    roots: [os.homedir(), os.tmpdir()],
  });

  const client = new ClientSession({
    capabilities: ['exec', 'exec.pty', 'exec.pgroup', 'exec.signals.posix'],
    end: () => serverSession.transportEnded(),
    extensions: [RUN_ENV_EXTENSION],
    implementation: { name: 'test-brain', version: '0.0.1' },
    token,
    write: (bytes) => {
      const copy = new Uint8Array(bytes);
      queueMicrotask(() => serverSession.message(copy));
    },
  });

  const serverSession = server.session({
    end: () => client.transportEnded(),
    write: (bytes) => {
      const copy = new Uint8Array(bytes);
      queueMicrotask(() => client.message(copy));
    },
  });

  await client.connect();
  return {
    client,
    close: () => client.close(StatusCode.OK, 'done'),
  };
};

const runExec = (
  client: ClientSession,
  options: { argv: string[]; env?: Record<string, string>; ticket?: string },
) =>
  new Promise<{ code: number; stderr: string; stdout: string }>((resolve) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let code = -1;
    client.openExec(
      {
        argv: options.argv,
        clearEnv: false,
        cwd: os.tmpdir(),
        env: options.env ?? {},
        ...(options.ticket
          ? { extensions: { [RUN_ENV_EXTENSION]: encodeRunEnvRequest({ ticket: options.ticket }) } }
          : {}),
        noStdin: true,
      },
      {
        onClose: () =>
          resolve({
            code,
            stderr: Buffer.concat(stderr).toString('utf8'),
            stdout: Buffer.concat(stdout).toString('utf8'),
          }),
        onOutput: (out) => {
          if (out.body.case === 'stdout') stdout.push(Buffer.from(out.body.value));
          else if (out.body.case === 'stderr') stderr.push(Buffer.from(out.body.value));
          else if (out.body.case === 'exited' && out.body.value.status.case === 'code') {
            code = out.body.value.status.value;
          }
        },
      },
    );
  });

describe('execRunEnv', () => {
  it('encodes and decodes run-env extension payloads and rejects malformed input', () => {
    const encoded = encodeRunEnvRequest({ ticket: 'ticket-abc-123' });
    expect(decodeRunEnvRequest(encoded)).toEqual({ ticket: 'ticket-abc-123' });
    expect(decodeRunEnvRequest(Buffer.from('{}'))).toBeUndefined();
    expect(decodeRunEnvRequest(Buffer.from('not-json'))).toBeUndefined();
    expect(
      decodeRunEnvRequest(Buffer.from(JSON.stringify({ ticket: 'x'.repeat(129) }))),
    ).toBeUndefined();
  });

  it('masks secrets across arbitrary chunk boundaries without corrupting other bytes', () => {
    const secret = 'ghp_SuperSecretToken987654';
    const masker = new BufferSecretMasker([secret]);
    const input = Buffer.from(`before ${secret} middle ${secret.slice(0, 18)}`, 'utf8');

    const parts: Uint8Array[] = [];
    for (let i = 0; i < input.length; i += 3) {
      const out = masker.push(input.subarray(i, i + 3));
      if (out.length > 0) parts.push(out);
    }
    const tail = masker.flush();
    if (tail.length > 0) parts.push(tail);

    const result = Buffer.concat(parts.map((p) => Buffer.from(p))).toString('utf8');
    expect(result).toBe('before [redacted] middle [redacted]');
    expect(result).not.toContain('ghp_Super');
  });

  it('builds Hand env with sanitized agentEnv, GitHub helpers, and masked secret values', () => {
    const built = buildHandExecEnv(
      {
        agentEnv: {
          CUSTOM_FLAG: 'enabled',
          LOBEHUB_JWT: 'blocked',
          PATH: '/evil',
        },
        credentials: {
          ANTHROPIC_API_KEY: 'sk-ant-secret-value',
          GITHUB_TOKEN: 'ghp_hand_token_value',
          GIT_USERNAME: 'octocat',
        },
      },
      { GIT_CONFIG_COUNT: '1' },
    );

    expect(built.agentEnv).toEqual({ CUSTOM_FLAG: 'enabled' });
    expect(built.credentialEnv).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-secret-value',
      GH_TOKEN: 'ghp_hand_token_value',
      GITHUB_TOKEN: 'ghp_hand_token_value',
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
      GIT_CONFIG_KEY_2: 'credential.https://github.com.helper',
      GIT_USERNAME: 'octocat',
    });
    expect(built.credentialEnv).not.toHaveProperty('LOBEHUB_MASKED_ENV');
    expect(built.maskedValues).toEqual(['sk-ant-secret-value', 'ghp_hand_token_value']);
  });

  it('caches redeemed payloads per ticket, deduplicates concurrent lookups, and clears on close', async () => {
    const redeem = vi
      .fn()
      .mockResolvedValueOnce({ credentials: { GITHUB_TOKEN: 'ghp_cached_token_1' } })
      .mockResolvedValueOnce(undefined);
    const cached = createCachedRunEnvResolver(redeem);

    const [a, b] = await Promise.all([cached.resolve('t1'), cached.resolve('t1')]);
    expect(a).toEqual({ credentials: { GITHUB_TOKEN: 'ghp_cached_token_1' } });
    expect(b).toEqual(a);
    expect(redeem).toHaveBeenCalledTimes(1);

    // Undefined answers are not cached.
    expect(await cached.resolve('t2')).toBeUndefined();
    expect(redeem).toHaveBeenCalledTimes(2);

    cached.clear();
    redeem.mockResolvedValueOnce({ credentials: { GITHUB_TOKEN: 'ghp_fresh_token_2' } });
    expect(await cached.resolve('t1')).toEqual({
      credentials: { GITHUB_TOKEN: 'ghp_fresh_token_2' },
    });
    expect(redeem).toHaveBeenCalledTimes(3);
  });

  it('injects agentEnv and GitHub credentials on Hand, masks secret output, and keeps later runs clean', async () => {
    const secret = 'ghp_hand_only_secret_token_999';
    const resolveRunEnv = vi.fn(async (ticket: string) => {
      if (ticket !== 'valid-ticket') return undefined;
      return {
        agentEnv: { AGENT_CUSTOM_VAR: 'from-agent-settings' },
        credentials: { GITHUB_TOKEN: secret },
      };
    });

    const pair = await createWiredRbepPair(resolveRunEnv);
    try {
      const script = [
        'const payload = {',
        '  agentVar: process.env.AGENT_CUSTOM_VAR || "",',
        '  hasGithubToken: Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN === process.env.GH_TOKEN && process.env.GITHUB_TOKEN.startsWith("ghp_")),',
        '  hasGitHelper: Object.values(process.env).some((v) => v?.includes("credential.https://github.com.helper")),',
        '  leaked: process.env.GITHUB_TOKEN || "",',
        '};',
        'process.stdout.write(JSON.stringify(payload));',
        'process.stderr.write("err:" + (process.env.GITHUB_TOKEN || ""));',
      ].join('\n');

      const authorized = await runExec(pair.client, {
        argv: [process.execPath, '-e', script],
        ticket: 'valid-ticket',
      });
      expect(authorized.code).toBe(0);
      expect(authorized.stdout).not.toContain(secret);
      expect(authorized.stderr).not.toContain(secret);
      expect(authorized.stderr).toBe('err:[redacted]');
      expect(JSON.parse(authorized.stdout)).toEqual({
        agentVar: 'from-agent-settings',
        hasGitHelper: true,
        hasGithubToken: true,
        leaked: '[redacted]',
      });

      // A subsequent command without a ticket (next unauthorized run) sees nothing from the previous run.
      const unauthorized = await runExec(pair.client, {
        argv: [process.execPath, '-e', script],
      });
      expect(unauthorized.code).toBe(0);
      expect(JSON.parse(unauthorized.stdout)).toEqual({
        agentVar: '',
        hasGitHelper: false,
        hasGithubToken: false,
        leaked: '',
      });
    } finally {
      pair.close();
    }
  });
});
