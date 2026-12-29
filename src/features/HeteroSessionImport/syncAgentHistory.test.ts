import { beforeEach, describe, expect, it, vi } from 'vitest';

import { syncHistoryToAgent } from './syncAgentHistory';

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  importSessions: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
}));

vi.mock('@/services/electron/heteroSession', () => ({
  electronHeteroSessionService: { listLocalSessions: mocks.list, readLocalSession: mocks.read },
}));
vi.mock('@/services/topic', () => ({
  topicService: {
    getHeteroSessionImportStatus: mocks.getStatus,
    importHeteroSessions: mocks.importSessions,
  },
}));

const digest = (sessionId: string, source = 'claude-code') => ({
  endAt: '2026-12-06T10:00:00Z',
  filePath: `/x/${sessionId}.jsonl`,
  messageCount: 2,
  sessionId,
  source,
});

describe('syncHistoryToAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.read.mockImplementation(async ({ filePath }) => ({
      clientId: filePath,
      messages: [],
    }));
    mocks.importSessions.mockResolvedValue([{ insertedMessages: 4 }]);
  });

  it('imports only this source, skips ignored dirs and already imported sessions', async () => {
    mocks.list.mockResolvedValue({
      groups: [
        {
          dirPref: undefined,
          sessions: [digest('a'), digest('b')],
          source: 'claude-code',
          workingDirectory: '/p',
        },
        {
          dirPref: 'ignored',
          sessions: [digest('c')],
          source: 'claude-code',
          workingDirectory: '/q',
        },
        { sessions: [digest('d', 'codex')], source: 'codex', workingDirectory: '/p' },
      ],
    });
    mocks.getStatus.mockResolvedValue({
      imported: [{ sourceEndAt: '2026-12-06T10:00:00Z', topicClientId: 'claude-code-session-b' }],
      linked: [],
    });

    const result = await syncHistoryToAgent({ agentId: 'agt', source: 'claude-code' });

    expect(result).toEqual({ failed: 0, messages: 4, sessions: 1, skipped: 0 });
    expect(mocks.importSessions).toHaveBeenCalledTimes(1);
  });

  it('counts deleted topics as skipped and read failures as failed', async () => {
    mocks.list.mockResolvedValue({
      groups: [
        { sessions: [digest('a'), digest('b')], source: 'claude-code', workingDirectory: '/p' },
      ],
    });
    mocks.getStatus.mockResolvedValue({ imported: [], linked: [] });
    mocks.importSessions.mockResolvedValueOnce([{ skippedReason: 'deleted' }]);
    mocks.read.mockResolvedValueOnce({ clientId: 'a', messages: [] }).mockResolvedValueOnce(null);

    const result = await syncHistoryToAgent({ agentId: 'agt', source: 'claude-code' });

    expect(result).toEqual({ failed: 1, messages: 0, sessions: 0, skipped: 1 });
  });

  it('leaves a session alone that is already imported in another scope', async () => {
    mocks.list.mockResolvedValue({
      groups: [{ sessions: [digest('a')], source: 'claude-code', workingDirectory: '/p' }],
    });
    mocks.getStatus.mockResolvedValue({ imported: [], linked: [] });
    mocks.importSessions.mockResolvedValue([{ insertedMessages: 0, skippedReason: 'other_scope' }]);

    const result = await syncHistoryToAgent({ agentId: 'agt', source: 'claude-code' });

    expect(result).toEqual({ failed: 0, messages: 0, sessions: 0, skipped: 1 });
  });
});
