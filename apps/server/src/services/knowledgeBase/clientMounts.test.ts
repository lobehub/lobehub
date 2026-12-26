// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getKnowledgeBaseIdsMountedByBrowsers } from '@/server/services/knowledgeBaseAccess';

import { resolveClientReadMounts, resolveClientSearchMounts } from './clientMounts';

const exists = vi.hoisted(() => vi.fn());
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return {
      existsById: exists,
      getAgentAssignedKnowledge: async () => ({
        knowledgeBases: [
          { id: 'mounted', enabled: true },
          { id: 'disabled', enabled: false },
          { id: 'unrequested', enabled: true },
        ],
      }),
    };
  }),
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  getKnowledgeBaseIdsMountedByBrowsers: vi.fn(),
}));

describe('client search mount authorization', () => {
  const scope = { userId: 'member', workspaceId: 'workspace' };
  const message = { ...scope, role: 'tool', agentId: 'agent', id: 'tool' };
  const plugin = {
    ...scope,
    identifier: 'builtin-knowledge-base',
    apiName: 'searchKnowledgeBase',
    arguments: '{"query":"test"}',
  };
  const findById = vi.fn();
  const findFirst = vi.fn();
  const ctx = {
    ...scope,
    messageModel: { findById },
    serverDB: { query: { messagePlugins: { findFirst } } },
  } as unknown as Parameters<typeof resolveClientSearchMounts>[0];
  const input = {
    query: 'test',
    knowledgeIds: ['mounted', 'disabled', 'other'],
    toolMessageId: 'tool',
  };
  const restricted = ['mounted', 'disabled', 'other', 'unrequested'];
  beforeEach(() => {
    vi.clearAllMocks();
    findById.mockResolvedValue(message);
    findFirst.mockResolvedValue(plugin);
    exists.mockResolvedValue(true);
    vi.mocked(getKnowledgeBaseIdsMountedByBrowsers).mockResolvedValue(['mounted']);
  });

  it.each(['builtin-knowledge-base', 'lobe-knowledge-base', 'lobe-agent-documents'])(
    'requires a browser-authorized mount on the persisted agent for %s',
    async (identifier) => {
      findFirst.mockResolvedValue({ ...plugin, identifier });
      const request =
        identifier === 'lobe-agent-documents' ? { ...input, agentId: 'agent' } : input;
      expect(await resolveClientSearchMounts(ctx, request, restricted)).toEqual(['mounted']);
      expect(exists).toHaveBeenCalledWith('agent');
      expect(getKnowledgeBaseIdsMountedByBrowsers).toHaveBeenCalledWith(
        expect.anything(),
        { agentId: 'agent' },
        ['mounted'],
      );
      vi.mocked(getKnowledgeBaseIdsMountedByBrowsers).mockResolvedValue([]);
      expect(await resolveClientSearchMounts(ctx, request, restricted)).toEqual([]);
    },
  );

  it.each([
    { agentId: 'other' },
    { toolMessageId: undefined },
    { fileIds: ['private'] },
    { query: 'other' },
    { topK: 80 },
  ])('denies direct or changed requests %o', async (change) => {
    expect(await resolveClientSearchMounts(ctx, { ...input, ...change }, restricted)).toEqual([]);
    expect(getKnowledgeBaseIdsMountedByBrowsers).not.toHaveBeenCalled();
  });

  it.each([{ apiName: 'readKnowledge' }, { identifier: 'unrelated' }, { identifier: null }])(
    'rejects a different or missing search tool %o',
    async (change) => {
      findFirst.mockResolvedValueOnce({ ...plugin, ...change });
      expect(await resolveClientSearchMounts(ctx, input, restricted)).toEqual([]);
      expect(getKnowledgeBaseIdsMountedByBrowsers).not.toHaveBeenCalled();
    },
  );

  it('never reuses a search, foreign tool or changed batch to read restricted content', async () => {
    const fileIds = ['docs_a', 'file_b'];
    const read = { ...plugin, apiName: 'readKnowledge', arguments: JSON.stringify({ fileIds }) };
    const request = { fileIds, toolMessageId: 'tool' };
    for (const row of [
      plugin,
      { ...read, identifier: 'lobe-agent-documents' },
      { ...read, arguments: 'invalid' },
      { ...read, userId: 'other' },
      { ...read, arguments: '{"fileIds":["docs_a","file_x"]}' },
    ]) {
      findFirst.mockResolvedValueOnce(row);
      expect(await resolveClientReadMounts(ctx, request, restricted)).toEqual([]);
    }
    expect(await resolveClientReadMounts(ctx, { fileIds }, restricted)).toEqual([]);
    expect(getKnowledgeBaseIdsMountedByBrowsers).not.toHaveBeenCalled();
  });

  it('rejects foreign messages and inaccessible agents', async () => {
    findById
      .mockResolvedValueOnce({ ...message, userId: 'other' })
      .mockResolvedValueOnce({ ...message, workspaceId: 'other' });
    exists.mockResolvedValue(false);
    for (let i = 0; i < 3; i++)
      expect(await resolveClientSearchMounts(ctx, input, restricted)).toEqual([]);
    expect(getKnowledgeBaseIdsMountedByBrowsers).not.toHaveBeenCalled();
  });
});
