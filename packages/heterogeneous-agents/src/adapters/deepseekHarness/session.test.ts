import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { DSH_ACP_PROFILE_ARGS, listDshAcpModels, spawnDshAcpSession } from './session';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__');

const MODEL_CONFIG = [
  {
    category: 'model',
    currentValue: '["deepseek-official","deepseek-v4-flash"]',
    id: 'model',
    options: [
      {
        group: 'deepseek-official',
        name: 'DeepSeek',
        options: [
          { name: 'deepseek-v4-flash', value: '["deepseek-official","deepseek-v4-flash"]' },
          { name: 'DeepSeek-V4-Pro', value: '["deepseek-official","deepseek-v4-pro"]' },
        ],
      },
    ],
    type: 'select',
  },
];

/**
 * A stand-in `dsh --profile acp`: answers the ACP lifecycle and, on
 * `session/prompt`, replays `session/update` notifications recorded from the
 * real 0.2.0-rc.2 runtime. Every request it receives is logged for assertions.
 */
const FAKE_RUNTIME = `
const fs = require('node:fs');
const [, , profileFlag, profile] = process.argv;
const log = (frame) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: [profileFlag, profile], frame, jwtFile: process.env.LOBEHUB_JWT_FILE, jwtFileContent: process.env.LOBEHUB_JWT_FILE && fs.existsSync(process.env.LOBEHUB_JWT_FILE) ? fs.readFileSync(process.env.LOBEHUB_JWT_FILE, 'utf8') : undefined }) + '\\n');
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
const config = JSON.parse(process.env.FAKE_CONFIG);
let pendingPrompt;
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  const lines = buffer.split('\\n');
  buffer = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    log(frame);
    const { id, method, params } = frame;
    if (method === 'initialize') {
      const sessionCapabilities = process.env.FAKE_NO_RESUME ? {} : { close: {}, list: {}, resume: {} };
      send({ id, result: { agentCapabilities: { sessionCapabilities }, authMethods: [], protocolVersion: 1 } });
    } else if (method === 'session/new') {
      send({ id, result: { configOptions: config, sessionId: 'dsh-new' } });
    } else if (method === 'session/resume' && process.env.FAKE_RESUME_ERROR) {
      send({ id, error: { code: -32602, message: process.env.FAKE_RESUME_ERROR } });
    } else if (method === 'session/resume') {
      send({ id, result: { configOptions: config } });
    } else if (method === 'session/set_config_option') {
      send({ id, result: { configOptions: config } });
    } else if (method === 'session/close') {
      send({ id, result: {} });
    } else if (method === 'session/prompt') {
      if (process.env.FAKE_HANG) { pendingPrompt = id; continue; }
      const recorded = fs.readFileSync(process.env.FAKE_FIXTURE, 'utf8').trim().split('\\n');
      for (const update of recorded) process.stdout.write(update.split('{{sessionId}}').join(params.sessionId) + '\\n');
      send({ id, result: { stopReason: 'end_turn' } });
    } else if (method === 'session/cancel') {
      if (pendingPrompt !== undefined) send({ id: pendingPrompt, result: { stopReason: 'cancelled' } });
    }
  }
});
`;

interface RunOptions {
  env?: Record<string, string>;
  fixture?: string;
  model?: string;
  resumeSessionId?: string;
}

const start = async ({
  env = {},
  fixture = 'acp-text-turn',
  model,
  resumeSessionId,
}: RunOptions) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-acp-'));
  const logPath = path.join(dir, 'requests.jsonl');
  const command = path.join(dir, 'dsh');
  await writeFile(command, `#!${process.execPath}\n${FAKE_RUNTIME}`);
  await chmod(command, 0o755);
  const handle = spawnDshAcpSession({
    command,
    cwd: dir,
    env: {
      FAKE_CONFIG: JSON.stringify(MODEL_CONFIG),
      FAKE_FIXTURE: path.join(FIXTURES, `${fixture}.jsonl`),
      FAKE_LOG: logPath,
      ...env,
    },
    model,
    operationId: 'op-dsh',
    resumeSessionId,
  });
  return { dir, handle, logPath };
};

const collect = async (handle: ReturnType<typeof spawnDshAcpSession>, text = 'hello') => {
  const events: AgentStreamEvent[] = [];
  for await (const event of handle.prompt(text)) events.push(event);
  return events;
};

const requestsOf = async (logPath: string) =>
  (await readFile(logPath, 'utf8'))
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          argv: string[];
          frame: any;
          jwtFile?: string;
          jwtFileContent?: string;
        },
    );

const methodsOf = async (logPath: string) =>
  (await requestsOf(logPath)).map(({ frame }) => frame.method);

const textOf = (events: AgentStreamEvent[]) =>
  events
    .filter((e) => e.type === 'stream_chunk' && (e.data as any).chunkType === 'text')
    .map((e) => (e.data as any).content)
    .join('');

describe('spawnDshAcpSession', () => {
  it('opens a new harness session on the acp profile and streams the reply', async () => {
    const { handle, logPath } = await start({});

    const events = await collect(handle, 'say it');

    const requests = await requestsOf(logPath);
    expect(requests[0].argv).toEqual([...DSH_ACP_PROFILE_ARGS]);
    expect(requests.map(({ frame }) => frame.method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt',
    ]);
    expect(requests[2].frame.params).toEqual({
      prompt: [{ text: 'say it', type: 'text' }],
      sessionId: 'dsh-new',
    });
    expect(handle.sessionId).toBe('dsh-new');
    expect(textOf(events)).toBe('ACP profile OK');
    expect(events.find((e) => e.type === 'stream_start')?.data).toMatchObject({
      model: 'deepseek-v4-flash',
      provider: 'deepseek-harness',
      sessionId: 'dsh-new',
    });
    expect(events.every((e) => e.operationId === 'op-dsh')).toBe(true);
    expect(events.at(-1)?.type).toBe('agent_runtime_end');
  });

  it('pairs a tool call with its result across the two model steps it spans', async () => {
    const { handle } = await start({ fixture: 'acp-bash-tool' });

    const events = await collect(handle);

    const toolStart = events.find((e) => e.type === 'tool_start');
    expect((toolStart?.data as any).toolCalling).toMatchObject({
      apiName: 'bash',
      identifier: 'deepseek-harness',
    });
    expect(events.find((e) => e.type === 'tool_result')?.data).toMatchObject({
      content: 'dsh-acp-proof-0207\n',
      isError: false,
    });
    expect(textOf(events)).toBe('dsh-acp-proof-0207');
    expect(events.filter((e) => e.type === 'stream_start').map((e) => e.stepIndex)).toEqual([0, 1]);
  });

  it('shows a delegated subagent as its tool call and final answer', async () => {
    const { handle } = await start({ fixture: 'acp-subagent' });

    const events = await collect(handle);

    expect((events.find((e) => e.type === 'tool_start')?.data as any).toolCalling.apiName).toBe(
      'subagent',
    );
    expect(events.find((e) => e.type === 'tool_result')?.data).toMatchObject({
      content: 'child answer 42',
    });
  });

  it('continues a persisted harness session with session/resume', async () => {
    const { dir, handle, logPath } = await start({ resumeSessionId: 'dsh-prev' });

    await collect(handle);

    const requests = await requestsOf(logPath);
    expect(requests.map(({ frame }) => frame.method)).toEqual([
      'initialize',
      'session/resume',
      'session/prompt',
    ]);
    expect(requests[1].frame.params).toEqual({ cwd: dir, mcpServers: [], sessionId: 'dsh-prev' });
    expect(requests[2].frame.params.sessionId).toBe('dsh-prev');
    expect(handle.sessionId).toBe('dsh-prev');
  });

  it.each([
    {
      details: { kind: 'resume_thread_not_found', method: 'session/resume' },
      message: 'Invalid params: session is not resumable: dsh-prev',
      name: 'marks a lost session',
    },
    {
      details: { method: 'session/resume' },
      message: 'Invalid params: session is already active: dsh-prev',
      name: 'does not mark a session another process holds',
    },
  ])('$name so the caller knows whether to start a new one', async ({ details, message }) => {
    const { handle } = await start({
      env: { FAKE_RESUME_ERROR: message },
      resumeSessionId: 'dsh-prev',
    });
    const events: AgentStreamEvent[] = [];

    await expect(
      (async () => {
        for await (const event of handle.prompt('hello')) events.push(event);
      })(),
    ).rejects.toThrow(message);

    expect(events.find((event) => event.type === 'error')?.data).toMatchObject({ details });
    expect(handle.sessionId).toBeUndefined();
  });

  it('refuses to resume on a runtime that cannot, instead of opening a blank session', async () => {
    const { handle, logPath } = await start({
      env: { FAKE_NO_RESUME: '1' },
      resumeSessionId: 'dsh-prev',
    });

    await expect(collect(handle)).rejects.toThrow(/cannot resume.*npm i -g @deepseek-ai\/dsh/);
    expect(await methodsOf(logPath)).toEqual(['initialize']);
  });

  it('selects the exact persisted tuple when providers offer the same model name', async () => {
    const value = '["gateway","deepseek-v4-pro"]';
    const config = structuredClone(MODEL_CONFIG);
    config[0].options.push({
      group: 'gateway',
      name: 'Gateway',
      options: [{ name: 'DeepSeek-V4-Pro', value }],
    });
    const { handle, logPath } = await start({
      env: { FAKE_CONFIG: JSON.stringify(config) },
      model: value,
    });

    await collect(handle);

    const setConfig = (await requestsOf(logPath)).find(
      ({ frame }) => frame.method === 'session/set_config_option',
    );
    expect(setConfig?.frame.params.value).toBe(value);
  });

  it('discovers grouped models over ACP without prompting, preserving tuple IDs', async () => {
    const { dir, logPath } = await start({});

    const models = await listDshAcpModels({
      commandPath: path.join(dir, 'dsh'),
      cwd: dir,
      env: { ...process.env, FAKE_CONFIG: JSON.stringify(MODEL_CONFIG), FAKE_LOG: logPath },
    });

    expect(models).toEqual([
      {
        id: '["deepseek-official","deepseek-v4-flash"]',
        label: 'deepseek-v4-flash',
        modelId: 'deepseek-v4-flash',
        providerId: 'deepseek-official',
      },
      {
        id: '["deepseek-official","deepseek-v4-pro"]',
        label: 'DeepSeek-V4-Pro',
        modelId: 'deepseek-v4-pro',
        providerId: 'deepseek-official',
      },
    ]);
    expect(await methodsOf(logPath)).toEqual(['initialize', 'session/new', 'session/close']);
  });

  it('dedupes repeated choice values from the runtime catalog', async () => {
    const { dir, logPath } = await start({});
    const duplicateConfig = [
      {
        ...MODEL_CONFIG[0],
        options: [
          {
            group: 'deepseek-official',
            name: 'DeepSeek',
            options: [
              { name: 'deepseek-v4-flash', value: '["deepseek-official","deepseek-v4-flash"]' },
              {
                name: 'deepseek-v4-flash (dup)',
                value: '["deepseek-official","deepseek-v4-flash"]',
              },
              { name: 'DeepSeek-V4-Pro', value: '["deepseek-official","deepseek-v4-pro"]' },
            ],
          },
        ],
      },
    ];

    const models = await listDshAcpModels({
      commandPath: path.join(dir, 'dsh'),
      cwd: dir,
      env: { ...process.env, FAKE_CONFIG: JSON.stringify(duplicateConfig), FAKE_LOG: logPath },
    });

    expect(models.map(({ id }) => id)).toEqual([
      '["deepseek-official","deepseek-v4-flash"]',
      '["deepseek-official","deepseek-v4-pro"]',
    ]);
  });

  it('switches to a requested model the runtime offers', async () => {
    const { handle, logPath } = await start({ model: 'deepseek-v4-pro' });

    const events = await collect(handle);

    const setConfig = (await requestsOf(logPath)).find(
      ({ frame }) => frame.method === 'session/set_config_option',
    );
    expect(setConfig?.frame.params).toEqual({
      configId: 'model',
      sessionId: 'dsh-new',
      value: '["deepseek-official","deepseek-v4-pro"]',
    });
    expect(events.find((e) => e.type === 'stream_start')?.data).toMatchObject({
      model: 'deepseek-v4-pro',
    });
  });

  it('keeps the harness default for a model it does not offer', async () => {
    const { handle, logPath } = await start({ model: 'deepseek-chat' });

    await collect(handle);

    expect(await methodsOf(logPath)).not.toContain('session/set_config_option');
  });

  it('cancels a running turn on dispose', async () => {
    const { handle, logPath } = await start({ env: { FAKE_HANG: '1' } });

    const events: AgentStreamEvent[] = [];
    const draining = (async () => {
      for await (const event of handle.prompt('long task')) events.push(event);
    })();
    await vi.waitFor(async () => expect(await methodsOf(logPath)).toContain('session/prompt'), {
      timeout: 5000,
    });

    await handle.dispose();
    await draining;

    expect(await methodsOf(logPath)).toContain('session/cancel');
    expect(events.at(-1)?.data).toMatchObject({ reason: 'interrupted' });
  });

  it('never launches the runtime when disposed before the turn starts', async () => {
    const { handle } = await start({});

    await handle.dispose();

    expect(await collect(handle)).toEqual([]);
    expect(handle.sessionId).toBeUndefined();
  });

  it('gives the harness a per-run JWT file when LOBEHUB_JWT is set and cleans it up after the turn', async () => {
    const { handle, logPath } = await start({ env: { LOBEHUB_JWT: 'dsh-op-jwt' } });

    await collect(handle);

    const requests = await requestsOf(logPath);
    const jwtPath = requests[0].jwtFile;
    expect(jwtPath).toBeDefined();
    expect(requests[0].jwtFileContent).toBe('dsh-op-jwt');
    expect(existsSync(path.dirname(jwtPath!))).toBe(false);
  });
});
