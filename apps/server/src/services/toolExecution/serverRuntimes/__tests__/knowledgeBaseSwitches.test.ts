// @vitest-environment node
import { KnowledgeBaseIdentifier } from '@lobechat/builtin-tool-knowledge-base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withKnowledgeBaseSwitches } from '../knowledgeBaseSwitches';

const { off } = vi.hoisted(() => ({ off: new Set<string>() }));

vi.mock('@/libs/mcp/connectorPermissionCheck', () => ({
  getConnectorToolPermission: async (_db: unknown, _user: string, id: string, api: string) =>
    id === KnowledgeBaseIdentifier && off.has(api) ? 'disabled' : null,
}));

const createRuntime = () => {
  const ok = () => vi.fn().mockResolvedValue({ content: 'ok', success: true });
  const inner = {
    createDocument: ok(),
    readKnowledge: ok(),
    searchKnowledgeBase: ok(),
    updateDocument: ok(),
    viewKnowledgeBase: ok(),
  };
  const runtime = withKnowledgeBaseSwitches({ ...inner } as any, {
    serverDB: {} as any,
    toolManifestMap: {},
    userId: 'user',
  });
  return { inner, runtime };
};

describe('withKnowledgeBaseSwitches', () => {
  beforeEach(() => off.clear());

  it.each(['createDocument', 'readKnowledge', 'updateDocument', 'viewKnowledgeBase'] as const)(
    'refuses %s in other knowledge bases once the user turned it off',
    async (api) => {
      off.add(api);
      const { inner, runtime } = createRuntime();

      const result = await runtime[api]({} as never);

      expect(result.success).toBe(false);
      expect(result.content).toContain('turned off by the user');
      expect(inner[api]).not.toHaveBeenCalled();
    },
  );

  it('passes calls on while nothing is turned off', async () => {
    const { inner, runtime } = createRuntime();
    const args = { documentId: 'docs_1', title: 'New' };

    expect(await runtime.updateDocument(args)).toEqual({ content: 'ok', success: true });
    expect(inner.updateDocument).toHaveBeenCalledWith(args);
  });
});
