// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { movePageToLoro, PageMoveBusyError } from '../migrate';

const page = vi.hoisted(() => ({ metadata: null as Record<string, unknown> | null }));

vi.mock('@/envs/app', () => ({
  appEnv: { AGENT_GATEWAY_SERVICE_TOKEN: 'token', AGENT_GATEWAY_URL: 'https://gateway.test' },
}));

vi.mock('@/server/services/resourcePermission', () => ({
  getResourceMeta: async () => ({ userId: 'owner', workspaceId: 'ws_1' }),
}));

vi.mock('@/database/models/document', () => ({
  DocumentModel: class {
    findById = async () => ({ metadata: page.metadata });
    setCollabCrdt = async (_id: string, crdt: string) => {
      page.metadata = { ...page.metadata, collabCrdt: crdt };
      return true;
    };
  },
}));

describe('movePageToLoro', () => {
  let drops: string[];
  let answer: Record<string, unknown>;

  beforeEach(() => {
    page.metadata = { emoji: '📄' };
    drops = [];
    answer = { ok: true };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        drops.push(`${init?.method} ${String(input)}`);
        return Response.json(answer);
      }),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('drops the Yjs room, which stores what it holds first, then marks the page', async () => {
    await movePageToLoro({} as any, 'doc_1');

    // `moved`: the room tells the people still in it the page is read-only, not deleted.
    expect(drops).toEqual([
      'DELETE https://gateway.test/api/documents/room?documentId=doc_1&reason=moved',
    ]);
    expect(page.metadata).toEqual({ collabCrdt: 'loro', emoji: '📄' });
  });

  it('leaves the page on Yjs while its room still holds edits it could not store', async () => {
    answer = { ok: true, pending: true };

    await expect(movePageToLoro({} as any, 'doc_1')).rejects.toBeInstanceOf(PageMoveBusyError);
    expect(page.metadata).toEqual({ emoji: '📄' });
  });

  it('does nothing for a page already on Loro', async () => {
    page.metadata = { collabCrdt: 'loro' };

    await movePageToLoro({} as any, 'doc_1');

    expect(drops).toEqual([]);
  });
});
