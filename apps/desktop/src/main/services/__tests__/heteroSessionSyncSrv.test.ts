import type * as Fs from 'node:fs';
import {
  appendFileSync,
  type FSWatcher,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type * as Os from 'node:os';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { HeteroSessionImportPayload } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ServerCalls from '@/controllers/gatewayDeviceServerCalls';
import { LambdaCallError } from '@/controllers/gatewayDeviceServerCalls';
import type { App } from '@/core/App';

import HeteroSessionSyncService from '../heteroSessionSyncSrv';

const mocks = vi.hoisted(() => ({
  dirs: { home: '', userData: '' },
  /** The service pauses this long after an upload. */
  gapUntil: 0,
  importSessions: vi.fn(),
  onChange: new Map<string, (event: string, name: string) => void>(),
  status: vi.fn(),
}));

vi.mock('@/const/dir', () => ({
  get userDataDir() {
    return mocks.dirs.userData;
  },
}));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => mocks.dirs.home,
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  watch: (root: string, _options: unknown, listener: (event: string, name: string) => void) => {
    mocks.onChange.set(root, listener);
    return { close: () => mocks.onChange.delete(root), on: vi.fn() } as unknown as FSWatcher;
  },
}));
vi.mock('@/controllers/RemoteServerConfigCtr', () => ({ default: class {} }));
vi.mock('@/controllers/gatewayDeviceServerCalls', async (importOriginal) => ({
  ...(await importOriginal<typeof ServerCalls>()),
  callLambdaMutation: async (_procedure: string, input: any, auth: any, workspaceId?: string) => {
    const results = await mocks.importSessions(input, auth, workspaceId);
    mocks.gapUntil = Date.now() + 1000;
    return results;
  },
  callLambdaQuery: () => mocks.status(),
}));

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-29T12:00:00.000Z');

const jwt = (sub: string) =>
  ['{"alg":"none"}', JSON.stringify({ exp: NOW / 1000 + 86_400, sub }), '']
    .map((part) => Buffer.from(part).toString('base64url'))
    .join('.');

const record = (sessionId: string, index: number, over: Record<string, unknown> = {}) => {
  const type = index % 2 === 0 ? 'user' : 'assistant';
  return {
    cwd: '/repo',
    entrypoint: 'cli',
    isSidechain: false,
    message: {
      content: [{ text: `${sessionId} ${index}`, type: 'text' }],
      id: `msg-${sessionId}-${index}`,
      role: type,
    },
    parentUuid: index > 0 ? `${sessionId}-${index - 1}` : null,
    sessionId,
    timestamp: new Date(NOW - 60 * MINUTE + index * 1000).toISOString(),
    type,
    uuid: `${sessionId}-${index}`,
    ...over,
  };
};

describe('HeteroSessionSyncService', () => {
  let stored: Record<string, unknown>;
  let service: HeteroSessionSyncService;
  let userId: string;

  const projects = () => path.join(mocks.dirs.home, '.claude', 'projects');
  const fileOf = (sessionId: string) => path.join(projects(), '-repo', `${sessionId}.jsonl`);
  const lines = (records: object[]) => records.map((item) => `${JSON.stringify(item)}\n`).join('');
  const touch = (sessionId: string, ageMs: number) => {
    const at = new Date(Date.now() - ageMs);
    utimesSync(fileOf(sessionId), at, at);
  };
  const writeSession = (sessionId: string, records: object[], ageMs = 60 * MINUTE) => {
    mkdirSync(path.dirname(fileOf(sessionId)), { recursive: true });
    writeFileSync(fileOf(sessionId), lines(records));
    touch(sessionId, ageMs);
  };
  const append = (sessionId: string, records: object[]) => {
    appendFileSync(fileOf(sessionId), lines(records));
    touch(sessionId, 0);
    mocks.onChange.get(projects())?.('change', path.join('-repo', `${sessionId}.jsonl`));
  };

  /** The clock is fake and the file system is not: lets a run go on until it waits for the clock. */
  const settle = async () => {
    do await new Promise((resolve) => setImmediate(resolve));
    while (service['running'] && Date.now() >= mocks.gapUntil);
  };
  const pass = async (ms: number) => {
    const step = Math.max(500, ms / 40);
    for (let left = ms; left > 0; left -= step) {
      await vi.advanceTimersByTimeAsync(Math.min(step, left));
      await settle();
    }
  };
  const uploads = () =>
    mocks.importSessions.mock.calls.map(([input]) => {
      const session = input.sessions[0] as HeteroSessionImportPayload;
      return [
        session.sessionId,
        ...session.messages.map((m) => m.clientId.replace('claude-code-', '')),
      ].join(' ');
    });
  const createService = () =>
    new HeteroSessionSyncService({
      browserManager: { broadcastToAllWindows: vi.fn() },
      getController: () => ({
        getAccessToken: async () => jwt(userId),
        getRemoteServerUrl: async () => 'https://lobe.test',
        refreshAccessToken: async () => ({ success: false }),
      }),
      storeManager: {
        get: (key: string, fallback: unknown) => stored[key] ?? fallback,
        set: (key: string, value: unknown) => (stored[key] = value),
      },
    } as unknown as App);
  const enable = (over = {}) =>
    service.updateConfig({
      enabled: true,
      targets: { 'claude-code': { agentId: 'agent-cc' } },
      ...over,
    });

  beforeEach(() => {
    vi.useFakeTimers({
      now: NOW,
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    mocks.dirs.home = mkdtempSync(path.join(tmpdir(), 'session-sync-'));
    mocks.dirs.userData = path.join(mocks.dirs.home, 'user-data');
    mocks.gapUntil = 0;
    mocks.onChange.clear();
    mocks.status.mockReset().mockResolvedValue({ imported: [], linked: [] });
    mocks.importSessions.mockReset().mockImplementation(async ({ sessions }) => [
      {
        insertedMessages: 1,
        sessionId: sessions[0].sessionId,
        topicId: `t-${sessions[0].sessionId}`,
      },
    ]);
    stored = {};
    userId = 'alice';
    service = createService();
  });

  afterEach(async () => {
    service.destroy();
    await pass(2000);
    vi.useRealTimers();
    rmSync(mocks.dirs.home, { force: true, recursive: true });
  });

  it('does nothing until it is switched on, then goes newest first and one by one', async () => {
    writeSession('old', [record('old', 0), record('old', 1)], 90 * MINUTE);
    writeSession('new', [record('new', 0), record('new', 1)], 30 * MINUTE);
    service.start();
    await pass(11 * MINUTE);
    expect(uploads()).toEqual([]);

    await enable();
    await pass(500);
    expect(uploads()).toEqual(['new new-0 new-1']);
    await pass(3000);
    expect(uploads()).toEqual(['new new-0 new-1', 'old old-0 old-1']);
    expect(mocks.importSessions.mock.calls[0][0]).toMatchObject({
      agentId: 'agent-cc',
      automatic: { continues: false },
    });
    expect(await service.getState()).toMatchObject({ failures: [], pending: 0, synced: 2 });
  });

  it('uploads only the new messages once a session is quiet, also after a restart', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    service.start();
    await enable();
    await pass(3000);

    append('s', [record('s', 2)]);
    await pass(20_000);
    append('s', [record('s', 3)]);
    await pass(20_000);
    expect(uploads()).toHaveLength(1);
    await pass(15_000);
    expect(uploads()).toEqual(['s s-0 s-1', 's s-2 s-3']);
    expect(mocks.importSessions.mock.calls[1][0].automatic).toEqual({ continues: true });

    service.destroy();
    service = createService();
    service.start();
    await pass(5000);
    expect(uploads()).toHaveLength(2);
    append('s', [record('s', 4), record('s', 5)]);
    await pass(35_000);
    expect(uploads().at(-1)).toBe('s s-4 s-5');
  });

  it('waits for a tool result, and gives up waiting when the session was left', async () => {
    const calls = record('s', 1, {
      message: {
        content: [{ id: 't1', input: {}, name: 'Bash', type: 'tool_use' }],
        id: 'msg-tool',
        role: 'assistant',
      },
    });
    writeSession('s', [record('s', 0), calls], MINUTE);
    service.start();
    await enable();
    await pass(3000);
    expect(uploads()).toEqual(['s s-0']);
    await pass(5 * MINUTE);
    expect(uploads()).toHaveLength(1);
    await pass(5 * MINUTE);
    expect(uploads()).toEqual(['s s-0', 's s-1']);
  });

  it('leaves out LobeHub runs, scripts, ignored folders and known sessions', async () => {
    const session = (id: string, over: object) => [
      record(id, 0, over as Record<string, unknown>),
      record(id, 1),
    ];
    writeSession('run', session('run', { entrypoint: 'lobehub' }));
    writeSession('script', session('script', { entrypoint: 'sdk-cli' }));
    writeSession('temp', session('temp', { cwd: '/tmp/x' }));
    writeSession('ignored', session('ignored', { cwd: '/secret' }));
    writeSession('resumed', [
      ...session('resumed', {}),
      record('resumed', 2, { entrypoint: 'lobehub' }),
    ]);
    writeSession('linked', session('linked', {}));
    writeSession('imported', session('imported', {}));
    writeSession('mine', session('mine', {}));
    stored.heteroSessionDirPrefs = { 'claude-code::/secret': 'ignored' };
    mocks.status.mockResolvedValue({
      imported: [
        {
          messageCount: 2,
          sourceEndAt: record('imported', 1).timestamp,
          topicClientId: 'claude-code-session-imported',
          topicId: 'topic-imported',
        },
      ],
      linked: ['linked'],
    });
    service.start();
    await enable();
    await pass(10_000);
    expect(uploads()).toEqual(['mine mine-0 mine-1']);
    expect(mocks.status).toHaveBeenCalledTimes(1);

    // Restoring a folder brings its sessions in.
    stored.heteroSessionDirPrefs = {};
    service.dirPrefsChanged();
    await pass(5000);
    expect(uploads()).toEqual(['mine mine-0 mine-1', 'ignored ignored-0 ignored-1']);
  });

  it('can leave the history out', async () => {
    writeSession('before', [record('before', 0), record('before', 1)]);
    service.start();
    await enable({ includeHistory: false });
    await pass(5000);
    expect(uploads()).toEqual([]);

    const timestamp = new Date(Date.now()).toISOString();
    writeSession('after', [record('after', 0, { timestamp }), record('after', 1, { timestamp })]);
    await pass(11 * MINUTE);
    expect(uploads()).toEqual(['after after-0 after-1']);

    await service.updateConfig({ includeHistory: true });
    await pass(5000);
    expect(uploads()).toHaveLength(2);
  });

  it('waits when the server is busy and goes on by itself', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    mocks.importSessions.mockRejectedValueOnce(new LambdaCallError('topic.import', 503));
    service.start();
    await enable();
    await pass(5000);
    expect(uploads()).toHaveLength(1);
    expect(await service.getState()).toMatchObject({ failures: [], pending: 1 });
    expect((await service.getState()).error).toContain('503');

    await pass(2 * MINUTE);
    expect(uploads()).toHaveLength(2);
    expect(await service.getState()).toMatchObject({ error: undefined, pending: 0, synced: 1 });
  });

  it('passes over a session the server refuses, until the person asks again', async () => {
    writeSession('bad', [record('bad', 0), record('bad', 1)], 20 * MINUTE);
    writeSession('good', [record('good', 0), record('good', 1)], 40 * MINUTE);
    mocks.importSessions.mockImplementation(async ({ sessions }) => {
      if (sessions[0].sessionId === 'bad') throw new LambdaCallError('topic.import', 500);
      return [{ topicId: 't' }];
    });
    service.start();
    await enable();
    await pass(5000);
    expect(uploads()).toEqual(['bad bad-0 bad-1', 'good good-0 good-1']);

    await pass(120 * MINUTE);
    const attempts = uploads().filter((item) => item.startsWith('bad')).length;
    expect(attempts).toBe(5);
    expect((await service.getState()).failures).toMatchObject([{ filePath: fileOf('bad') }]);

    await service.retry();
    await pass(5000);
    expect(uploads().filter((item) => item.startsWith('bad'))).toHaveLength(6);
  });

  it('stops retrying a refused end as well', async () => {
    const call = record('s', 1, {
      message: {
        content: [{ id: 't1', input: {}, name: 'Bash', type: 'tool_use' }],
        id: 'msg-tool',
        role: 'assistant',
      },
    });
    writeSession('s', [record('s', 0), call], MINUTE);
    service.start();
    await enable();
    await pass(3000);
    expect(uploads()).toEqual(['s s-0']);

    mocks.importSessions.mockRejectedValue(new LambdaCallError('topic.import', 413));
    await pass(180 * MINUTE);
    expect(uploads()).toHaveLength(6);
  });

  it('finds what a subagent wrote while the app was closed', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    service.start();
    await enable();
    await pass(3000);
    service.destroy();
    await pass(1000);

    const dir = path.join(projects(), '-repo', 's', 'subagents');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'agent-1.jsonl');
    writeFileSync(
      file,
      lines([record('s', 10, { isSidechain: true, parentUuid: null, uuid: 'sub-1' })]),
    );
    const at = new Date(Date.now() - 40 * MINUTE);
    utimesSync(file, at, at);

    service = createService();
    service.start();
    await pass(5000);
    expect(mocks.importSessions.mock.calls.at(-1)![0].sessions[0]).toMatchObject({
      messages: [],
      threads: [{ clientId: 'claude-code-thread-agent-1' }],
    });
  });

  it('uploads what a subagent added since the session was imported by hand', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    const dir = path.join(projects(), '-repo', 's', 'subagents');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'agent-1.jsonl');
    writeFileSync(
      file,
      lines([record('s', 10, { isSidechain: true, parentUuid: null, uuid: 'sub-1' })]),
    );
    const at = new Date(Date.now() - 40 * MINUTE);
    utimesSync(file, at, at);
    mocks.status.mockResolvedValue({
      imported: [
        {
          messageCount: 2,
          sourceEndAt: record('s', 1).timestamp,
          topicClientId: 'claude-code-session-s',
          topicId: 'topic-s',
        },
      ],
      linked: [],
    });
    service.start();
    await enable();
    await pass(3000);
    expect(mocks.importSessions).toHaveBeenCalledTimes(1);
    expect(mocks.importSessions.mock.calls[0][0].sessions[0].threads).toMatchObject([
      { clientId: 'claude-code-thread-agent-1' },
    ]);
  });

  it('asks for each account what it already has', async () => {
    writeSession('a', [record('a', 0), record('a', 1)], 20 * MINUTE);
    writeSession('b', [record('b', 0), record('b', 1)], 40 * MINUTE);
    await enable();
    userId = 'bob';
    await enable();
    userId = 'alice';
    // The person signs in as someone else in the middle of a run.
    mocks.importSessions.mockImplementation(async ({ sessions }) => {
      userId = 'bob';
      return [{ topicId: `t-${sessions[0].sessionId}` }];
    });
    service.start();
    await pass(8000);
    expect(uploads()).toEqual(['a a-0 a-1', 'a a-0 a-1', 'b b-0 b-1']);
    expect(mocks.status).toHaveBeenCalledTimes(2);
  });

  it('stops for a CLI whose agent is gone until another one is chosen', async () => {
    writeSession('a', [record('a', 0), record('a', 1)]);
    writeSession('b', [record('b', 0), record('b', 1)], 90 * MINUTE);
    mocks.importSessions.mockRejectedValueOnce(new LambdaCallError('topic.import', 404));
    service.start();
    await enable();
    await pass(30 * MINUTE);
    expect(uploads()).toHaveLength(1);
    expect((await service.getState()).unavailable).toEqual(['claude-code']);

    await service.updateConfig({
      targets: { 'claude-code': { agentId: 'agent-2', workspaceId: 'ws-1' } },
    });
    await pass(5000);
    expect(uploads()).toHaveLength(3);
    expect(mocks.importSessions.mock.calls[2][0].agentId).toBe('agent-2');
    expect(mocks.importSessions.mock.calls[2][2]).toBe('ws-1');
  });

  it('keeps the switch and the progress per account', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    service.start();
    await enable();
    await pass(3000);
    expect(uploads()).toHaveLength(1);

    userId = 'bob';
    append('s', [record('s', 2), record('s', 3)]);
    await pass(20 * MINUTE);
    expect(uploads()).toHaveLength(1);
    expect(await service.getState()).toMatchObject({ config: { enabled: false }, synced: 0 });

    userId = 'alice';
    await pass(11 * MINUTE);
    expect(uploads()).toEqual(['s s-0 s-1', 's s-2 s-3']);
  });

  it('stops when it is switched off', async () => {
    writeSession('s', [record('s', 0), record('s', 1)]);
    service.start();
    await enable();
    await pass(3000);
    await service.updateConfig({ enabled: false });
    append('s', [record('s', 2), record('s', 3)]);
    await pass(30 * MINUTE);
    expect(uploads()).toHaveLength(1);
    expect(mocks.onChange.size).toBe(0);
  });
});
