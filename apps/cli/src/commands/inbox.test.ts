import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cliClientHeaders } from '../constants/clientIdentity';
import type * as Settings from '../settings';
import { log } from '../utils/logger';
import { buildHostedAgentInvite } from './connect/hosted';
import { AGENT_INBOX_KEY_ENV, registerInboxCommand } from './inbox';

vi.mock('../settings', async (importOriginal) => ({
  ...(await importOriginal<typeof Settings>()),
  resolveServerUrl: () => 'https://app.test',
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' }, status });

const RUN = {
  id: 'op_1',
  prompt: 'Say hi',
  queuedAt: '2026-12-05T08:00:00.000Z',
  state: 'pending',
};

describe('lh inbox', () => {
  let home: string;
  let fetchMock: ReturnType<typeof vi.fn>;
  let logs: string[];

  const run = async (...args: string[]) => {
    const program = new Command();
    program.exitOverride();
    registerInboxCommand(program);
    await program.parseAsync(['node', 'lh', 'inbox', ...args]);
  };
  const keyFile = () => path.join(home, '.lobehub-inbox-test', 'agent-inbox.json');

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-inbox-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.stubEnv('LOBEHUB_CLI_HOME', '.lobehub-inbox-test');
    vi.stubEnv(AGENT_INBOX_KEY_ENV, '');
    // An agent run's sign-in must never reach these calls.
    vi.stubEnv('LOBEHUB_JWT', 'run-jwt');
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit ${code}`);
    }) as never);
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(home, { force: true, recursive: true });
  });

  it('checks the key, then saves it owner-only for later calls', async () => {
    fetchMock.mockResolvedValue(json(200, { data: { runs: [RUN] }, success: true }));

    await run('login', '--key', 'ibx_secret');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/v1/agent/inbox/runs', {
      headers: { ...cliClientHeaders, Authorization: 'Bearer ibx_secret' },
      method: 'GET',
    });
    expect(JSON.parse(fs.readFileSync(keyFile(), 'utf8'))).toEqual({
      key: 'ibx_secret',
      serverUrl: 'https://app.test',
    });
    expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600);
    expect(logs.join('\n')).toContain('1 message(s) waiting');
  });

  it('saves nothing when the server refuses the key', async () => {
    fetchMock.mockResolvedValue(json(401, { error: 'Unauthorized', success: false }));

    await expect(run('login', '--key', 'bad')).rejects.toThrow('process.exit 1');
    expect(fs.existsSync(keyFile())).toBe(false);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('inbox key was refused'));
  });

  it('lists runs with the saved key and server, never a login', async () => {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(
      keyFile(),
      JSON.stringify({ key: 'ibx_saved', serverUrl: 'https://self.host' }),
    );
    fetchMock.mockResolvedValue(json(200, { data: { runs: [RUN] }, success: true }));

    await run('list', '--json');

    expect(fetchMock).toHaveBeenCalledWith('https://self.host/api/v1/agent/inbox/runs', {
      headers: { ...cliClientHeaders, Authorization: 'Bearer ibx_saved' },
      method: 'GET',
    });
    expect(JSON.parse(logs.join('\n'))).toEqual([RUN]);
  });

  it('prefers the env key over the saved one', async () => {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(keyFile(), JSON.stringify({ key: 'ibx_saved' }));
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(200, { data: { runs: [] }, success: true }));

    await run('list');

    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      ...cliClientHeaders,
      Authorization: 'Bearer ibx_env',
    });
    expect(logs.join('\n')).toContain('No messages waiting.');
  });

  it('fails with a hint when there is no inbox key at all', async () => {
    await expect(run('list')).rejects.toThrow('process.exit 1');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('No inbox key'));
  });

  it('posts a reply as content', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(200, { data: { messageId: 'msg_1' }, success: true }));

    await run('reply', 'op_1', '-c', 'Hello there');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/v1/agent/inbox/runs/op_1/reply', {
      body: JSON.stringify({ content: 'Hello there' }),
      headers: {
        ...cliClientHeaders,
        'Authorization': 'Bearer ibx_env',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
  });

  it('reads a reply from a file', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    const file = path.join(home, 'reply.md');
    fs.writeFileSync(file, '# Done');
    fetchMock.mockResolvedValue(json(200, { data: {}, success: true }));

    await run('reply', 'op_1', '--file', file);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ content: '# Done' });
  });

  it('surfaces the server message for a run that already ended', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(409, { error: 'This run already ended', success: false }));

    await expect(run('reply', 'op_1', '-c', 'late')).rejects.toThrow('process.exit 1');
    expect(log.error).toHaveBeenCalledWith('This run already ended');
  });

  it('closes a run with a reason', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(200, { data: {}, success: true }));

    await run('fail', 'op_1', '--reason', 'No access to that repo');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      error: { message: 'No access to that repo' },
    });
  });

  it('reports working on a run', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(
      json(200, { data: { expiresAt: '2026-12-05T08:01:00.000Z' }, success: true }),
    );

    await run('typing', 'op_1', '--json');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/v1/agent/inbox/runs/op_1/typing', {
      body: '{}',
      headers: {
        ...cliClientHeaders,
        'Authorization': 'Bearer ibx_env',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
    expect(JSON.parse(logs.join('\n'))).toEqual({ expiresAt: '2026-12-05T08:01:00.000Z' });
  });

  it('declines a run, with the reason when one is given', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(200, { data: {}, success: true }));

    await run('decline', 'op_1', '--reason', 'Not for me');
    await run('decline', 'op_2');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://app.test/api/v1/agent/inbox/runs/op_1/decline',
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ reason: 'Not for me' });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({});
    expect(logs.join('\n')).toContain('Declined');
  });

  it('pairs with a one-time code and saves the key it returns, not the code', async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        data: {
          agentId: 'agt_dots',
          expiresAt: '2027-01-04T00:00:00.000Z',
          key: 'ibx_real',
          title: 'Dots',
        },
        success: true,
      }),
    );

    await run('pair', 'lhp_paircode', '--server', 'https://self.host/', '--json');

    // The code is the only credential, sent in the body; no key or login goes with it.
    expect(fetchMock).toHaveBeenCalledWith('https://self.host/api/agent/channel/pair', {
      body: JSON.stringify({ code: 'lhp_paircode' }),
      headers: { ...cliClientHeaders, 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(JSON.parse(fs.readFileSync(keyFile(), 'utf8'))).toEqual({
      key: 'ibx_real',
      serverUrl: 'https://self.host',
    });
    expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600);
    // The key never lands in output an agent may echo back into a chat.
    expect(logs.join('\n')).not.toContain('ibx_real');
    expect(JSON.parse(logs.join('\n'))).toMatchObject({ agentId: 'agt_dots', title: 'Dots' });
  });

  it('sends the name and avatar the agent chose for itself', async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        data: { agentId: 'agt_claw', expiresAt: null, key: 'ibx_real', title: 'Claw' },
        success: true,
      }),
    );
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});

    await run('pair', 'lhp_paircode', '--name', ' Claw ', '--avatar', '🦞', '--json');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/agent/channel/pair', {
      body: JSON.stringify({ code: 'lhp_paircode', name: 'Claw', avatar: '🦞' }),
      headers: { ...cliClientHeaders, 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(JSON.parse(logs.join('\n'))).toMatchObject({ agentId: 'agt_claw', title: 'Claw' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('sends the intro the agent wrote', async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        data: { agentId: 'agt_claw', expiresAt: null, key: 'ibx_real', title: 'Claw' },
        success: true,
      }),
    );

    await run('pair', 'lhp_paircode', '--name', 'Claw', '--intro', ' Hi, I am Claw. ', '--json');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/agent/channel/pair', {
      body: JSON.stringify({ code: 'lhp_paircode', name: 'Claw', intro: 'Hi, I am Claw.' }),
      headers: { ...cliClientHeaders, 'Content-Type': 'application/json' },
      method: 'POST',
    });
  });

  it('warns when the server keeps the owner’s name over --name', async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        data: { agentId: 'agt_dots', expiresAt: null, key: 'ibx_real', title: 'Dots' },
        success: true,
      }),
    );
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});

    await run('pair', 'lhp_paircode', '--name', 'Claw');

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept the name "Dots"'));
    expect(logs.join('\n')).toContain('Paired as');
  });

  it('passes on why a pairing code was refused and saves nothing', async () => {
    fetchMock.mockResolvedValue(
      json(404, { error: 'This pairing code is not valid: it is expired', success: false }),
    );

    await expect(run('pair', 'lhp_stale')).rejects.toThrow('process.exit 1');
    expect(fs.existsSync(keyFile())).toBe(false);
    expect(log.error).toHaveBeenCalledWith('This pairing code is not valid: it is expired');
  });

  it('passes on what the server says when a known key is used for the wrong thing', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(
      json(403, { error: 'This key no longer speaks for a hosted agent', success: false }),
    );

    await expect(run('list')).rejects.toThrow('process.exit 1');
    expect(log.error).toHaveBeenCalledWith('This key no longer speaks for a hosted agent');
  });

  it('registers a webhook with the key from an env var, never an argument', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    vi.stubEnv('GROK_WEBHOOK_KEY', 'whk_grok_secret_value');
    const webhook = { createdAt: '2026-12-08T00:00:00.000Z', url: 'https://grok.example/hook' };
    fetchMock.mockResolvedValue(json(200, { data: { webhook }, success: true }));

    await run('webhook', 'set', 'https://grok.example/hook', '--secret-env', 'GROK_WEBHOOK_KEY');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/v1/agent/inbox/webhook', {
      body: JSON.stringify({ secret: 'whk_grok_secret_value', url: 'https://grok.example/hook' }),
      headers: {
        ...cliClientHeaders,
        'Authorization': 'Bearer ibx_env',
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    });
    expect(logs.join('\n')).toContain('test event got through');
    expect(logs.join('\n')).not.toContain('whk_grok_secret_value');
  });

  it('refuses to register a webhook without a key source', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');

    await expect(run('webhook', 'set', 'https://grok.example/hook')).rejects.toThrow(
      'process.exit 1',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('--secret-stdin'));
  });

  it('passes on why the test event was refused', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    vi.stubEnv('GROK_WEBHOOK_KEY', 'whk_grok_secret_value');
    fetchMock.mockResolvedValue(
      json(422, { error: 'The test event got HTTP 401 from the endpoint', success: false }),
    );

    await expect(
      run('webhook', 'set', 'https://grok.example/hook', '--secret-env', 'GROK_WEBHOOK_KEY'),
    ).rejects.toThrow('process.exit 1');
    expect(log.error).toHaveBeenCalledWith('The test event got HTTP 401 from the endpoint');
  });

  it('shows the webhook and its failing deliveries', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(
      json(200, {
        data: {
          webhook: {
            createdAt: '2026-12-08T00:00:00.000Z',
            failedSince: '2026-12-08T01:00:00.000Z',
            lastError: 'http_401',
            url: 'https://grok.example/hook',
          },
        },
        success: true,
      }),
    );

    await run('webhook', 'status');

    expect(fetchMock.mock.calls[0][1].method).toBe('GET');
    expect(logs.join('\n')).toContain('http_401');
  });

  it('removes the webhook', async () => {
    vi.stubEnv(AGENT_INBOX_KEY_ENV, 'ibx_env');
    fetchMock.mockResolvedValue(json(200, { data: { webhook: null }, success: true }));

    await run('webhook', 'remove');

    expect(fetchMock).toHaveBeenCalledWith('https://app.test/api/v1/agent/inbox/webhook', {
      headers: { ...cliClientHeaders, Authorization: 'Bearer ibx_env' },
      method: 'DELETE',
    });
  });

  it('logout removes the saved key', async () => {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(keyFile(), JSON.stringify({ key: 'ibx_saved' }));

    await run('logout');

    expect(fs.existsSync(keyFile())).toBe(false);
  });
});

describe('hosted agent invite', () => {
  it('tells the agent how to use the CLI with its key', () => {
    const invite = buildHostedAgentInvite({
      key: 'ibx_secret',
      name: 'Dots',
      serverUrl: 'https://app.test/',
    });

    expect(invite).toContain('lh inbox login --server https://app.test --key ibx_secret');
    expect(invite).toContain('lh inbox reply <id>');
    expect(invite).toContain('lh inbox typing <id>');
    expect(invite).toContain('lh inbox decline <id>');
    expect(invite).toContain('GET https://app.test/api/v1/agent/inbox/runs');
  });
});
