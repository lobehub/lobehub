import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { registerBriefCommand } from './brief';

const { client, mockGetTrpcClient, mockResolveWorkspaceRef } = vi.hoisted(() => ({
  client: {
    brief: {
      create: { mutate: vi.fn() },
      listUnresolved: { query: vi.fn() },
      resolve: { mutate: vi.fn() },
    },
  },
  mockGetTrpcClient: vi.fn(),
  mockResolveWorkspaceRef: vi.fn(async (ref?: string) => ref),
}));

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../api/workspaceRef', () => ({ resolveWorkspaceRef: mockResolveWorkspaceRef }));

const run = async (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerBriefCommand(program);
  await program.parseAsync(['node', 'lh', 'brief', ...args]);
};

describe('lh brief', () => {
  let logged: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('LOBEHUB_TOPIC_ID', '');
    vi.stubEnv('LOBEHUB_AGENT_ID', '');
    mockGetTrpcClient.mockResolvedValue(client);
    client.brief.create.mutate.mockResolvedValue({ data: { id: 'brf_1' }, success: true });
    client.brief.resolve.mutate.mockResolvedValue({ data: { id: 'brf_1' }, success: true });
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => void logged.push(parts.join(' ')));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('asks for a decision that leads back to the conversation', async () => {
    await run(
      'create',
      '--title',
      'Review the plan',
      '--summary',
      'Two questions',
      '--topic-id',
      'tpc_1',
      '--agent-id',
      'agt_1',
      '--workspace',
      'ws_1',
      '--json',
    );

    expect(mockGetTrpcClient).toHaveBeenCalledWith('ws_1');
    expect(client.brief.create.mutate).toHaveBeenCalledWith({
      actions: [
        {
          key: 'openConversation',
          label: 'Open conversation',
          type: 'link',
          url: '/agent/agt_1/tpc_1',
        },
      ],
      agentId: 'agt_1',
      priority: 'normal',
      summary: 'Two questions',
      title: 'Review the plan',
      topicId: 'tpc_1',
      type: 'decision',
    });
    expect(JSON.parse(logged.join('\n'))).toEqual({ id: 'brf_1' });
  });

  it('defaults to the conversation it runs in', async () => {
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_env');
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_env');

    await run('create', '--title', 'T', '--summary', 'S');

    expect(client.brief.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agt_env', topicId: 'tpc_env' }),
    );
  });

  // Without an agent there is no address to open, and the default answers would
  // approve something nobody asked about.
  it('refuses a decision nobody could answer', async () => {
    await expect(run('create', '--title', 'T', '--summary', 'S')).rejects.toThrow('exit 1');
    expect(client.brief.create.mutate).not.toHaveBeenCalled();
  });

  it('leaves other types with their own default actions', async () => {
    await run('create', '--title', 'T', '--summary', 'S', '--type', 'insight');

    expect(client.brief.create.mutate).toHaveBeenCalledWith({
      priority: 'normal',
      summary: 'S',
      title: 'T',
      type: 'insight',
    });
  });

  it('sends the card of a file with the brief', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lh-brief-'));
    const file = path.join(dir, 'card.json');
    const operations = [{ createSurface: { surfaceId: 'rate' }, version: '1.0' }];
    writeFileSync(file, JSON.stringify({ operations }));
    try {
      await run('create', '--title', 'T', '--summary', 'S', '--type', 'insight', '--card', file);
    } finally {
      rmSync(dir, { recursive: true });
    }

    expect(client.brief.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ surface: { operations } }),
    );
  });

  it('sends what the user weighs with a decision, and only with one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lh-brief-'));
    const file = path.join(dir, 'details.json');
    const decision = { points: [{ label: 'Risk', text: 'Nine files change.' }] };
    writeFileSync(file, JSON.stringify(decision));
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_env');
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_env');
    try {
      const base = ['create', '--title', 'T', '--summary', 'S', '--details', file];
      await expect(run(...base, '--type', 'result')).rejects.toThrow('exit 1');
      expect(client.brief.create.mutate).not.toHaveBeenCalled();
      await run(...base);
    } finally {
      rmSync(dir, { recursive: true });
    }

    expect(client.brief.create.mutate).toHaveBeenCalledWith(expect.objectContaining({ decision }));
  });

  it('writes nothing when the card file cannot be read', async () => {
    await expect(
      run('create', '--title', 'T', '--summary', 'S', '--type', 'insight', '--card', '/no/card'),
    ).rejects.toThrow('exit 1');
    expect(client.brief.create.mutate).not.toHaveBeenCalled();
  });

  it('marks a report with nothing new, but not a decision', async () => {
    await run('create', '--title', 'T', '--summary', 'S', '--type', 'result', '--unchanged');
    expect(client.brief.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ noChange: true }),
    );

    client.brief.create.mutate.mockClear();
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_env');
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_env');
    await expect(run('create', '--title', 'T', '--summary', 'S', '--unchanged')).rejects.toThrow(
      'exit 1',
    );
    expect(client.brief.create.mutate).not.toHaveBeenCalled();
  });

  it('rejects an unknown type before writing', async () => {
    await expect(
      run('create', '--title', 'T', '--summary', 'S', '--type', 'todo'),
    ).rejects.toThrow();
    expect(client.brief.create.mutate).not.toHaveBeenCalled();
  });

  it('resolves a brief', async () => {
    await run('resolve', 'brf_1', '--action', 'answered');

    expect(client.brief.resolve.mutate).toHaveBeenCalledWith({ action: 'answered', id: 'brf_1' });
  });

  it('lists what still waits, as JSON', async () => {
    client.brief.listUnresolved.query.mockResolvedValue({
      data: [{ id: 'brf_1', title: 'Review the plan', type: 'decision' }],
    });

    await run('list', '--json');

    expect(JSON.parse(logged.join('\n'))).toEqual([
      { id: 'brf_1', title: 'Review the plan', type: 'decision' },
    ]);
  });
});
