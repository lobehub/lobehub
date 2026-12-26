import { GeneralChatAgent } from '@lobechat/agent-runtime';
import { LobeActivatorManifest } from '@lobechat/builtin-tool-activator';
import { AgentDocumentsManifest, LibraryManifest } from '@lobechat/builtin-tool-agent-documents';
import { KnowledgeBaseManifest } from '@lobechat/builtin-tool-knowledge-base';
import { dynamicInterventionAudits } from '@lobechat/builtin-tools/dynamicInterventionAudits';
import type { ChatToolPayload } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { clientInterventionAudits } from './interventionAudits';

vi.mock('@/services/dashboard', () => ({ dashboardService: {} }));
vi.mock('@/services/electron/localFileService', () => ({ localFileService: {} }));
vi.mock('@/store/user/store', () => ({ getUserStoreState: () => ({ settings: {} }) }));

const mcp = {
  api: [{ description: 'Send', name: 'send', parameters: {} }],
  identifier: 'some-mcp-server',
  meta: { title: 'MCP' },
  type: 'mcp',
};

/** The instruction a run gives for one call, on its first step. */
const decide = async (
  audits: typeof dynamicInterventionAudits,
  identifier: string,
  apiName: string,
  args: Record<string, unknown>,
  {
    approvalMode = 'manual',
    documents = AgentDocumentsManifest,
  }: { approvalMode?: 'auto-run' | 'manual'; documents?: typeof AgentDocumentsManifest } = {},
) => {
  const agent = new GeneralChatAgent({
    agentConfig: { maxSteps: 10 },
    dynamicInterventionAudits: audits,
    modelRuntimeConfig: { model: 'test', provider: 'test' },
    operationId: 'op',
  });
  const call: ChatToolPayload = {
    apiName,
    arguments: JSON.stringify(args),
    id: 'call-1',
    identifier,
    type: 'builtin',
  };
  const result = await agent.runner(
    {
      payload: { hasToolsCalling: true, parentMessageId: 'msg-1', toolsCalling: [call] },
      phase: 'llm_result',
      session: { messageCount: 1, sessionId: 'op', status: 'running', stepCount: 1 },
    } as any,
    {
      messages: [],
      operationId: 'op',
      operationToolSet: {
        enabledToolIds: [LobeActivatorManifest.identifier],
        manifestMap: {
          [documents.identifier]: documents,
          [KnowledgeBaseManifest.identifier]: KnowledgeBaseManifest,
          [LobeActivatorManifest.identifier]: LobeActivatorManifest,
          [mcp.identifier]: mcp,
        },
        tools: [],
      },
      status: 'running',
      stepCount: 1,
      userInterventionConfig: { allowList: [], approvalMode },
    } as any,
  );
  return (Array.isArray(result) ? result : [result]).map((instruction) => instruction.type);
};

describe.each([
  ['server', dynamicInterventionAudits],
  ['client', clientInterventionAudits as typeof dynamicInterventionAudits],
])('approvals around the knowledge base tool in a %s run', (_, audits) => {
  const activate = (identifiers: string[]) =>
    decide(audits, LobeActivatorManifest.identifier, 'activateTools', { identifiers });

  it('activates it and reads without asking', async () => {
    expect(await activate([KnowledgeBaseManifest.identifier])).toEqual(['call_tool']);
    expect(
      await decide(audits, KnowledgeBaseManifest.identifier, 'searchKnowledgeBase', { query: 'q' }),
    ).toEqual(['call_tool']);
  });

  it('asks when the same request also activates a third-party tool', async () => {
    expect(await activate([mcp.identifier])).toEqual(['request_human_approve']);
    expect(await activate([KnowledgeBaseManifest.identifier, mcp.identifier])).toEqual([
      'request_human_approve',
    ]);
  });

  it('writes into the library without asking', async () => {
    expect(
      await decide(audits, KnowledgeBaseManifest.identifier, 'createDocument', {
        content: 'c',
        knowledgeBaseId: 'kb',
        title: 't',
      }),
    ).toEqual(['call_tool']);
  });

  it.each(['manual', 'auto-run'] as const)(
    'asks before deleting a library in %s mode',
    async (approvalMode) => {
      expect(
        await decide(
          audits,
          KnowledgeBaseManifest.identifier,
          'deleteKnowledgeBase',
          { id: 'kb' },
          { approvalMode },
        ),
      ).toEqual(['request_human_approve']);
    },
  );

  describe('when the documents tool serves every knowledge base', () => {
    const merged = { documents: LibraryManifest };
    const activateDocuments = (options?: typeof merged, others: string[] = []) =>
      decide(
        audits,
        LobeActivatorManifest.identifier,
        'activateTools',
        { identifiers: [LibraryManifest.identifier, ...others] },
        options,
      );

    it('activates it without asking, but not together with a third-party tool', async () => {
      expect(await activateDocuments(merged)).toEqual(['call_tool']);
      expect(await activateDocuments(merged, [mcp.identifier])).toEqual(['request_human_approve']);
    });

    it('still asks for the separate documents tool', async () => {
      expect(await activateDocuments()).toEqual(['request_human_approve']);
    });

    it('writes without asking and always asks before deleting a library', async () => {
      const call = (api: string, args: object, approvalMode?: 'auto-run') =>
        decide(audits, LibraryManifest.identifier, api, { ...args }, { ...merged, approvalMode });

      expect(await call('addFiles', { fileIds: ['f'], knowledgeBaseId: 'kb' })).toEqual([
        'call_tool',
      ]);
      expect(await call('deleteKnowledgeBase', { id: 'kb' })).toEqual(['request_human_approve']);
      expect(await call('deleteKnowledgeBase', { id: 'kb' }, 'auto-run')).toEqual([
        'request_human_approve',
      ]);
    });
  });
});
