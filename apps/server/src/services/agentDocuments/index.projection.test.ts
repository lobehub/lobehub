import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel } from '@/database/models/agentDocuments';

import { exportEditorDataSnapshot } from './headlessEditor';
import { AgentDocumentsService } from './index';

vi.mock('@/database/models/agentDocuments', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  AgentDocumentModel: vi.fn(),
  deriveAgentDocumentFields: vi.fn(() => ({})),
}));
vi.mock('./headlessEditor', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  exportEditorDataSnapshot: vi.fn(),
}));

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/agentSkill', () => ({ AgentSkillModel: vi.fn() }));
vi.mock('@/database/models/topicDocument', () => ({ TopicDocumentModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('../document', () => ({ DocumentService: vi.fn() }));
vi.mock('../file', () => ({ FileService: vi.fn() }));
vi.mock('../skill/resource', () => ({ SkillResourceService: vi.fn() }));
vi.mock('../agentDocumentVfs', () => ({ AgentDocumentVfsService: vi.fn() }));

const editorData = {
  root: { children: [{ children: [], type: 'paragraph' }], type: 'root' },
};

const pageDocument = (name: string) => ({
  agentId: 'agent-1',
  content: name,
  documentId: `docs_${name}`,
  editorData,
  fileType: 'agent/document',
  filename: `${name}.md`,
  id: `agd-${name}`,
  parentId: null,
  title: name,
});

describe('AgentDocumentsService document projection', () => {
  const db = {} as LobeChatDatabase;
  let findByAgent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    findByAgent = vi.fn();
    vi.mocked(AgentDocumentModel).mockImplementation(function (this: any) {
      Object.assign(this, { findByAgent });
    } as any);
  });

  // 2026-12-11: desktop 2.2 loads every document of an agent through getAgentDocuments. Projecting
  // them all in one microtask chain held the event loop for 5–13 s on the Pods.
  it('getAgentDocuments lets other requests run between documents', async () => {
    const events: string[] = [];
    vi.mocked(exportEditorDataSnapshot).mockImplementation(async ({ fallbackContent }) => {
      events.push(`project ${fallbackContent}`);
      return { content: `${fallbackContent} as Markdown`, editorData };
    });
    findByAgent.mockResolvedValue(['a', 'b', 'c'].map(pageDocument));

    const service = new AgentDocumentsService(db, 'user-1');
    const pending = service.getAgentDocuments('agent-1');
    setImmediate(() => events.push('other request'));
    const documents = await pending;

    expect(events).toEqual(['project a', 'other request', 'project b', 'project c']);
    expect(documents.map((document) => document.content)).toEqual([
      'a as Markdown',
      'b as Markdown',
      'c as Markdown',
    ]);
  });
});
