import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import type * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

const spawnEnvs: NodeJS.ProcessEnv[] = [];
let nextFakeProc: any = null;

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn((_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      spawnEnvs.push(options.env);
      return nextFakeProc;
    }),
  };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

const line = (message: Record<string, unknown>) => `${JSON.stringify(message)}\n`;

/** A Claude Code child that answers `mcp_status` with the server list the test sets. */
const createLiveProc = () => {
  const proc = new EventEmitter() as any;
  const stdin = new PassThrough();
  const stdinLines: any[] = [];
  const state = { servers: [] as Record<string, unknown>[] };
  proc.stdin = stdin;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn();
  proc.pid = 4321;
  stdin.on('data', (chunk: Buffer) => {
    for (const raw of chunk.toString().split('\n')) {
      if (!raw) continue;
      const message = JSON.parse(raw);
      stdinLines.push(message);
      if (message.type === 'control_request' && message.request.subtype === 'mcp_status') {
        proc.stdout.write(
          line({
            response: {
              request_id: message.request_id,
              response: { mcpServers: state.servers },
              subtype: 'success',
            },
            type: 'control_response',
          }),
        );
      }
    }
  });

  return {
    exit: () => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('exit', 0, null);
    },
    proc,
    state,
    userLines: () => stdinLines.filter((message) => message.type === 'user'),
  };
};

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const lobeCc = (status: string) => ({
  config: { headers: { authorization: 'Bearer secret' }, type: 'http', url: 'http://x' },
  name: 'lobe_cc',
  scope: 'dynamic',
  status,
});

describe('spawnAgent MCP startup wait (Claude Code)', () => {
  afterEach(() => {
    nextFakeProc = null;
    spawnEnvs.length = 0;
  });

  it('holds the first message until the MCP servers connect', async () => {
    const fake = createLiveProc();
    fake.state.servers = [lobeCc('pending')];
    nextFakeProc = fake.proc;
    const progress: unknown[] = [];
    const onSettled = vi.fn();
    const raw: Buffer[] = [];

    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      mcpStartupWait: {
        expectClaudeAiConnectors: false,
        onProgress: (servers) => progress.push(servers),
        onSettled,
      },
      onRawStdout: (chunk) => raw.push(chunk),
      operationId: 'op-mcp',
      prompt: 'hello',
    });
    const events: any[] = [];
    void (async () => {
      for await (const event of handle.events) events.push(event);
    })();
    await tick(600);

    expect(spawnEnvs[0].MCP_CONNECTION_NONBLOCKING).toBe('true');
    expect(handle.isMcpStartupPending!()).toBe(true);
    expect(fake.userLines()).toHaveLength(0);

    fake.state.servers = [lobeCc('connected')];
    await tick(600);

    expect(handle.isMcpStartupPending!()).toBe(false);
    expect(fake.userLines()[0]).toMatchObject({
      message: { content: [{ text: 'hello', type: 'text' }] },
    });
    expect(progress).toEqual([
      [{ name: 'lobe_cc', scope: 'dynamic', status: 'pending' }],
      [{ name: 'lobe_cc', scope: 'dynamic', status: 'connected' }],
    ]);
    expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'settled' }));
    const reports = events.filter((event) => event.data?.phase === 'mcp_startup');
    // The first report carries what the wait saw before the message was ready.
    expect(reports.map((event) => [event.data.state, event.data.servers?.[0]?.status])).toEqual([
      ['waiting', 'pending'],
      ['waiting', 'connected'],
      ['done', 'connected'],
    ]);
    expect(JSON.stringify(reports)).not.toContain('secret');
    const dump = Buffer.concat(raw).toString();
    expect(dump).toContain('"lobe_cc"');
    expect(dump).not.toContain('secret');
    handle.kill();
    fake.exit();
  });

  it('sends the message as soon as the wait is skipped', async () => {
    const fake = createLiveProc();
    fake.state.servers = [lobeCc('pending')];
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      mcpStartupWait: {},
      operationId: 'op-mcp',
      prompt: 'hello',
    });
    await tick(300);
    expect(fake.userLines()).toHaveLength(0);

    expect(handle.skipMcpStartup!()).toBe(true);
    await tick();

    expect(fake.userLines()).toHaveLength(1);
    handle.kill();
    fake.exit();
  });

  it('leaves Claude Code its own wait without the option', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-mcp',
      prompt: 'hello',
    });

    expect(spawnEnvs[0].MCP_CONNECTION_NONBLOCKING).toBe('false');
    await tick();
    expect(fake.userLines()).toHaveLength(1);
    handle.kill();
    fake.exit();
  });
});
