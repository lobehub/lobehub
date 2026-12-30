// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { listHiddenAttachments } from '@/server/modules/AgentRuntime/adapters/attachedFiles';

import { hiddenAttachments } from './materials';

vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  getRestrictedKnowledgeBaseIds: async () => ['restricted'],
}));

describe('attached files of a group turn', () => {
  const state = {
    principal: { actor: { bot: { isDirectMessage: false, isOwner: true, platform: 'telegram' } } },
    world: {
      agent: {
        files: [
          { enabled: true, id: 'shown' },
          { enabled: true, id: 'hidden' },
        ],
      },
    },
  } as unknown as Parameters<typeof hiddenAttachments>[0];

  it('preserves the resolved file instead of replacing it with the empty mount', () => {
    const file = { content: 'parsed', fileId: 'shown', filename: 'report', originalChars: 40 };
    const result = hiddenAttachments(state, {
      knowledge: { fileContents: [file] },
    } as Parameters<typeof hiddenAttachments>[1]);

    expect(result?.hiddenFiles).toEqual(['hidden']);
    expect(result?.knowledge.fileContents[0]).toEqual(file);
  });

  it('still excludes restricted files when the engine asks again', async () => {
    const serverDB = {
      query: { knowledgeBaseFiles: { findMany: async () => [{ fileId: 'hidden' }] } },
    };
    const ctx = { serverDB, userId: 'u' } as unknown as Parameters<typeof listHiddenAttachments>[0];
    const { AgentDocumentModel } = await import('@/database/models/agentDocuments');
    const read = vi
      .spyOn(AgentDocumentModel.prototype, 'listHiddenDocumentIds')
      .mockResolvedValue([]);
    try {
      expect(await listHiddenAttachments(ctx, state, ['shown', 'hidden'])).toEqual(['hidden']);
    } finally {
      read.mockRestore();
    }
  });
});
