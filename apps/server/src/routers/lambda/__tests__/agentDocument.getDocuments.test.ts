// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AgentDocumentModels from '@/database/models/agentDocuments';
import { createCallerFactory } from '@/libs/trpc/lambda';
import { createContextInner } from '@/libs/trpc/lambda/context';
import { AgentDocumentsService } from '@/server/services/agentDocuments';

import { agentDocumentRouter } from '../agentDocument';

const mocks = vi.hoisted(() => ({
  getAgentDocuments: vi.fn(),
  getServerDB: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: mocks.getServerDB,
}));

vi.mock('@/database/models/agentDocuments', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentDocumentModels>();

  return { ...actual, AgentDocumentModel: vi.fn() };
});

vi.mock('@/database/models/topic', () => ({ TopicModel: vi.fn() }));
vi.mock('@/database/models/topicDocument', () => ({ TopicDocumentModel: vi.fn() }));
vi.mock('@/server/services/agentDocuments', () => ({ AgentDocumentsService: vi.fn() }));
vi.mock('@/server/services/agentDocumentVfs', () => ({ AgentDocumentVfsService: vi.fn() }));
vi.mock('@/server/services/skillManagement', () => ({ SkillManagementService: vi.fn() }));

const createCaller = createCallerFactory(agentDocumentRouter);

describe('agentDocumentRouter.getDocuments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerDB.mockResolvedValue({ kind: 'server-db' });

    vi.mocked(AgentDocumentsService).mockImplementation(function () {
      return { getAgentDocuments: mocks.getAgentDocuments } as unknown as AgentDocumentsService;
    });
  });

  // 2026-12-11: desktop 2.2 fetched 10–70 MB per agent here, nearly all of it Lexical state it
  // never reads, and serializing it stalled the event loop on the Pods.
  it('returns each document with its Markdown content and without the editor state', async () => {
    mocks.getAgentDocuments.mockResolvedValue([
      {
        content: '# Plan',
        editorData: { root: { children: [], type: 'root' } },
        filename: 'plan.md',
        id: 'agd-1',
        title: 'Plan',
      },
    ]);

    const caller = createCaller(await createContextInner({ userId: 'user-1' }));
    const documents = await caller.getDocuments({ agentId: 'agent-1' });

    expect(mocks.getAgentDocuments).toHaveBeenCalledWith('agent-1');
    expect(documents).toEqual([
      { content: '# Plan', filename: 'plan.md', id: 'agd-1', title: 'Plan' },
    ]);
  });
});
