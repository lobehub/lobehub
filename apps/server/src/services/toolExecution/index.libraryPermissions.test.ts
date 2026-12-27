// @vitest-environment node
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { KnowledgeBaseIdentifier } from '@lobechat/builtin-tool-knowledge-base';
import { expect, it, vi } from 'vitest';

import { ToolExecutionService } from './index';

vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  assertCurrentToolDispatch: vi.fn(),
}));
vi.mock('@/libs/mcp/connectorPermissionCheck', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The user turned off "delete knowledge base" in the settings of the knowledge-base tool.
  getConnectorToolPermission: async (_db: unknown, _user: string, id: string, api: string) =>
    id === KnowledgeBaseIdentifier && api === 'deleteKnowledgeBase' ? 'disabled' : null,
}));

it('keeps an API turned off on the knowledge-base tool off in the documents tool', async () => {
  const execute = vi.fn().mockResolvedValue({ content: 'ok', success: true });
  const service = new ToolExecutionService({
    builtinToolsExecutor: { execute } as any,
    mcpService: {} as any,
  });
  const run = (apiName: string) =>
    service.executeTool(
      {
        apiName,
        arguments: '{"id":"kb_team"}',
        id: 'call',
        identifier: AgentDocumentsIdentifier,
        type: 'builtin',
      },
      { agentId: 'agt', serverDB: {} as any, toolManifestMap: {}, userId: 'user' },
    );

  expect((await run('deleteKnowledgeBase')).content).toContain('has been disabled by the user');
  expect(execute).not.toHaveBeenCalled();

  await run('listKnowledgeBases');
  expect(execute).toHaveBeenCalledOnce();
});
