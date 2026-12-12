import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const user = (id: string): UIChatMessage => ({ id, content: id, role: 'user' }) as UIChatMessage;
const assistant = (snapshot?: ContextReplaySnapshot) =>
  ({
    id: 'a1',
    content: 'EARLIER ANSWER',
    role: 'assistant',
    metadata: { contextReplay: snapshot },
  }) as UIChatMessage;
const run = (overrides: Partial<MessagesEngineParams> = {}) =>
  new MessagesEngine({
    contextReplay: { invocationId: 'a1' },
    enableSystemDate: false,
    messages: [user('u1')],
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'role',
    ...overrides,
  }).process();
const webTool = {
  api: [{ description: 'search', name: 'search', parameters: { properties: {}, type: 'object' } }],
  identifier: 'web',
  meta: { title: 'Web' },
  systemRole: 'Use web search',
  type: 'builtin',
} as never;

describe('context replay after source changes', () => {
  it('reports a history reset once, with the source that forced it', async () => {
    const first = await run();
    const onHistoryReset = vi.fn();
    const next = await run({
      contextReplay: {
        invocationId: 'a2',
        onHistoryReset,
        validateSources: async (ids) => ids.filter((id) => id === 'file:'),
      },
      // A mount the caller cannot see, as it reached the engine before the builder filtered it.
      knowledge: { fileContents: [{ content: 'MOUNTED', fileId: '', filename: 'a.md' }] },
      messages: [user('u1'), assistant(first.metadata.contextReplaySnapshot), user('u2')],
    });
    expect(JSON.stringify(next.messages)).not.toContain('EARLIER ANSWER');
    expect(onHistoryReset).toHaveBeenCalledTimes(1);
    expect(onHistoryReset).toHaveBeenCalledWith({
      invalidatedSnapshots: 0,
      keptMessages: 1,
      requested: false,
      revokedSourceIds: ['file:'],
      totalMessages: 3,
    });
  });

  it('counts the snapshots the host invalidated on load as the reset cause', async () => {
    const first = await run();
    const onHistoryReset = vi.fn();
    await run({
      contextReplay: { invocationId: 'a2', onHistoryReset },
      messages: [
        user('u1'),
        assistant({
          ...first.metadata.contextReplaySnapshot!,
          changes: [],
          invalidated: true,
          sourceIds: [],
        }),
        user('u2'),
      ],
    });
    expect(onHistoryReset).toHaveBeenCalledWith(
      expect.objectContaining({ invalidatedSnapshots: 1, keptMessages: 1, revokedSourceIds: [] }),
    );
  });

  it('reports nothing when only a withholdable source is gone', async () => {
    const first = await run({ toolsConfig: { manifests: [webTool] } });
    const onHistoryReset = vi.fn();
    await run({
      contextReplay: { invocationId: 'a2', onHistoryReset },
      messages: [user('u1'), assistant(first.metadata.contextReplaySnapshot), user('u2')],
    });
    expect(onHistoryReset).not.toHaveBeenCalled();
  });

  it('keeps the conversation when a tool is no longer enabled', async () => {
    const first = await run({ toolsConfig: { manifests: [webTool] } });
    expect(first.metadata.contextReplaySnapshot?.sourceIds).toContain('tool:web');
    const next = await run({
      contextReplay: { invocationId: 'a2' },
      messages: [user('u1'), assistant(first.metadata.contextReplaySnapshot), user('u2')],
    });
    const rendered = JSON.stringify(next.messages);
    expect(rendered).toContain('EARLIER ANSWER');
    expect(rendered).toContain('"u1"');
  });

  it('withholds a deleted memory without dropping the conversation', async () => {
    const first = await run();
    const snapshot: ContextReplaySnapshot = {
      ...first.metadata.contextReplaySnapshot!,
      changes: [
        {
          key: 'UserMemoryInjector',
          messages: [{ content: 'LIKES GREEN TEA', id: 'memory-0', role: 'user' }],
          sourceIds: ['memory:preferences:m1'],
        },
      ],
      sourceIds: ['memory:preferences:m1'],
    };
    const next = await run({
      contextReplay: {
        invocationId: 'a2',
        validateSources: async (ids) => ids.filter((id) => id.startsWith('memory:')),
      },
      messages: [user('u1'), assistant(snapshot), user('u2')],
    });
    const rendered = JSON.stringify(next.messages);
    expect(rendered).not.toContain('LIKES GREEN TEA');
    expect(rendered).toContain('EARLIER ANSWER');
  });

  it('fails the invocation instead of truncating history when source checks error', async () => {
    const first = await run({ toolsConfig: { manifests: [webTool] } });
    await expect(
      run({
        contextReplay: {
          invocationId: 'a2',
          validateSources: async () => {
            throw new Error('database unavailable');
          },
        },
        messages: [user('u1'), assistant(first.metadata.contextReplaySnapshot), user('u2')],
        toolsConfig: { manifests: [webTool] },
      }),
    ).rejects.toThrow('database unavailable');
  });

  it('does not carry a withheld memory into the next dependencies', async () => {
    const first = await run();
    const snapshot: ContextReplaySnapshot = {
      ...first.metadata.contextReplaySnapshot!,
      changes: [
        {
          key: 'UserMemoryInjector',
          messages: [{ content: 'LIKES GREEN TEA', id: 'memory-0', role: 'user' }],
          sourceIds: ['memory:preferences:m1'],
        },
      ],
      sourceIds: ['memory:preferences:m1'],
    };
    const next = await run({
      contextReplay: {
        invocationId: 'a2',
        validateSources: async (ids) => ids.filter((id) => id.startsWith('memory:')),
      },
      messages: [user('u1'), assistant(snapshot), user('u2')],
    });
    expect(next.metadata.contextReplaySnapshot?.sourceIds).not.toContain('memory:preferences:m1');
  });

  it('retries a committed invocation without the text of a deleted memory', async () => {
    const first = await run();
    const committed: ContextReplaySnapshot = {
      ...first.metadata.contextReplaySnapshot!,
      changes: [
        {
          key: 'UserMemoryInjector',
          messages: [{ content: 'LIKES GREEN TEA', id: 'memory-0', role: 'user' }],
          sourceIds: ['memory:preferences:m1'],
        },
      ],
      sourceIds: ['memory:preferences:m1'],
    };
    const retry = await run({
      contextReplay: {
        committedSnapshot: committed,
        invocationId: 'a1',
        validateSources: async (ids) => ids.filter((id) => id.startsWith('memory:')),
      },
    });
    expect(JSON.stringify(retry.messages)).not.toContain('LIKES GREEN TEA');
  });

  it('keeps the current turn tool results when a revoked source resets history', async () => {
    const toolCall = {
      apiName: 'activateSkill',
      arguments: '{"name":"reply"}',
      id: 'call_1',
      identifier: 'builtin-skills',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      { id: 'a0', content: 'OLD ANSWER', role: 'assistant' },
      {
        id: 'u2',
        content: 'said hello',
        role: 'user',
        fileList: [{ id: 'kb-file', name: 'kb.md' }],
      },
      { id: 'a2', content: '', role: 'assistant', tools: [toolCall] },
      {
        id: 't2',
        content: 'SKILL BODY',
        plugin: toolCall,
        role: 'tool',
        tool_call_id: 'call_1',
      },
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'file:kb-file'),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).not.toContain('OLD ANSWER');
    expect(rendered).toContain('said hello');
    expect(rendered).toContain('SKILL BODY');
    expect(rendered).toContain('call_1');
  });

  it('drops current-turn output that depended on a source revoked mid-turn', async () => {
    const call = (id: string) => ({
      apiName: 'readKnowledge',
      arguments: '{}',
      id,
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    });
    const snapshot = (invocationId: string, sourceIds: string[]) =>
      ({ changes: [], invocationId, sessionKey: 'x', sourceIds, version: 1 }) as never;
    const messages = [
      user('u1'),
      {
        id: 'a-old',
        content: 'USED SECRET',
        role: 'assistant',
        tools: [call('call_old')],
        metadata: { contextReplay: snapshot('a-old', ['file:secret']) },
      },
      {
        id: 't-old',
        content: 'SECRET BODY',
        plugin: call('call_old'),
        role: 'tool',
        tool_call_id: 'call_old',
      },
      {
        id: 'a-new',
        content: 'CLEAN STEP',
        role: 'assistant',
        tools: [call('call_new')],
        metadata: { contextReplay: snapshot('a-new', []) },
      },
      {
        id: 't-new',
        content: 'CLEAN RESULT',
        plugin: call('call_new'),
        role: 'tool',
        tool_call_id: 'call_new',
      },
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'file:secret'),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).not.toContain('USED SECRET');
    expect(rendered).not.toContain('SECRET BODY');
    expect(rendered).toContain('CLEAN STEP');
    expect(rendered).toContain('CLEAN RESULT');
  });

  it('withholds an earlier read of a deleted knowledge-base file without dropping the history', async () => {
    const read = {
      apiName: 'readKnowledge',
      arguments: '{"fileIds":["file_gone"]}',
      id: 'call_read',
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    };
    const snapshot = {
      changes: [],
      invocationId: 'a-read',
      sessionKey: 'x',
      sourceIds: ['document-read:file_gone'],
      version: 1,
    } as never;
    const messages = [
      user('u1'),
      {
        id: 'a-read',
        agentId: 'agt_1',
        content: '',
        role: 'assistant',
        tools: [read],
        metadata: { contextReplay: snapshot },
      },
      {
        id: 't-read',
        agentId: 'agt_1',
        content: 'GONE FILE BODY',
        plugin: read,
        role: 'tool',
        tool_call_id: 'call_read',
      },
      { id: 'a-reply', content: 'Dear Customer, EARLIER REPLY', role: 'assistant' },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        actorId: 'agt_1',
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'document-read:file_gone'),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('"u1"');
    expect(rendered).toContain('EARLIER REPLY');
    expect(rendered).toContain('"u2"');
    expect(rendered).not.toContain('GONE FILE BODY');
    expect(rendered).toContain('revoked_document_content');
    expect(rendered).toContain('call_read');
  });

  it('withholds a deleted file read by the group member that is replying', async () => {
    const read = {
      apiName: 'readKnowledge',
      arguments: '{"fileIds":["file_gone"]}',
      id: 'call_member',
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      {
        id: 'a-member',
        agentId: 'agt_member',
        content: '',
        role: 'assistant',
        tools: [read],
      },
      {
        id: 't-member',
        agentId: 'agt_member',
        content: 'MEMBER GONE BODY',
        plugin: read,
        role: 'tool',
        tool_call_id: 'call_member',
      },
      { id: 'a-reply', content: 'MEMBER REPLY', role: 'assistant' },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        actorId: 'agt_member',
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'document-read:file_gone'),
      },
      messages,
      revokedDocumentReads: [{ agentId: 'agt_member', documentIds: [] }, { documentIds: [] }],
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('MEMBER REPLY');
    expect(rendered).not.toContain('MEMBER GONE BODY');
  });

  it('still resets when a deleted read only survives inside a compressed group', async () => {
    const read = {
      apiName: 'readKnowledge',
      arguments: '{"fileIds":["file_gone"]}',
      id: 'call_old',
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      {
        id: 'g1',
        content: 'SUMMARY QUOTING GONE FILE',
        role: 'compressedGroup',
        compressedMessages: [
          {
            id: 'a-old',
            content: '',
            role: 'assistant',
            tools: [read],
            metadata: {
              contextReplay: {
                changes: [],
                invocationId: 'a-old',
                sessionKey: 'x',
                sourceIds: ['document-read:file_gone'],
                version: 1,
              },
            },
          },
        ],
      },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'document-read:file_gone'),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).not.toContain('SUMMARY QUOTING GONE FILE');
    expect(rendered).toContain('"u2"');
  });

  it('resets when the failed read was issued by another group member', async () => {
    const read = {
      apiName: 'readKnowledge',
      arguments: '{"fileIds":["file_gone"]}',
      id: 'call_member',
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      { id: 'a-member', agentId: 'agt_member', content: '', role: 'assistant', tools: [read] },
      {
        id: 't-member',
        agentId: 'agt_member',
        content: 'MEMBER BODY',
        plugin: read,
        role: 'tool',
        tool_call_id: 'call_member',
      },
      { id: 'a-reply', content: 'MEMBER REPLY', role: 'assistant' },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        actorId: 'agt_supervisor',
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'document-read:file_gone'),
      },
      messages,
      // The host sends no revoked-read sets when every member can still read everything.
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).not.toContain('MEMBER REPLY');
    expect(rendered).not.toContain('MEMBER BODY');
    expect(rendered).toContain('"u2"');
  });

  it('resets when a deleted read is visible but also survives inside a compressed group', async () => {
    const read = (id: string) => ({
      apiName: 'readKnowledge',
      arguments: '{"fileIds":["file_gone"]}',
      id,
      identifier: 'lobe-knowledge-base',
      type: 'builtin',
    });
    const messages = [
      user('u1'),
      {
        id: 'g1',
        content: 'SUMMARY QUOTING GONE FILE',
        role: 'compressedGroup',
        compressedMessages: [
          { id: 'a-old', content: '', role: 'assistant', tools: [read('call_old')] },
          {
            id: 't-old',
            content: 'OLD BODY',
            plugin: read('call_old'),
            role: 'tool',
            tool_call_id: 'call_old',
          },
        ],
      },
      { id: 'a-new', content: '', role: 'assistant', tools: [read('call_new')] },
      {
        id: 't-new',
        content: 'NEW BODY',
        plugin: read('call_new'),
        role: 'tool',
        tool_call_id: 'call_new',
      },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'document-read:file_gone'),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).not.toContain('SUMMARY QUOTING GONE FILE');
    expect(rendered).not.toContain('NEW BODY');
    expect(rendered).toContain('"u2"');
  });
  it('keeps the history when an agent document read in an earlier turn was deleted since', async () => {
    // Production: an agent whose document was soft-deleted weeks ago reset its history
    // on every later turn, because the deleted read was also denied as a `document:`
    // source, which is not withholdable. The read alone must be withheld.
    const read = {
      apiName: 'readDocument',
      arguments: '{"id":"binding-gone"}',
      id: 'call_doc',
      identifier: 'lobe-agent-documents',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      { id: 'a-read', agentId: 'agt_1', content: '', role: 'assistant', tools: [read] },
      {
        id: 't-read',
        agentId: 'agt_1',
        content: 'DELETED DOC BODY',
        plugin: read,
        role: 'tool',
        tool_call_id: 'call_doc',
      },
      { id: 'a-reply', content: 'Dear Customer, EARLIER REPLY', role: 'assistant' },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: { actorId: 'agt_1', invocationId: 'a3', validateSources: async () => [] },
      messages,
      revokedDocumentReads: [{ documentIds: ['binding-gone'] }],
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('"u1"');
    expect(rendered).toContain('EARLIER REPLY');
    expect(rendered).toContain('"u2"');
    expect(rendered).not.toContain('DELETED DOC BODY');
    expect(result.metadata.contextReplaySnapshot?.historyStartId).toBeUndefined();
  });

  it('keeps the history when a deleted document has no read left in the visible history', async () => {
    const result = await run({
      contextReplay: { actorId: 'agt_1', invocationId: 'a3', validateSources: async () => [] },
      messages: [user('u1'), assistant(), user('u2')],
      revokedDocumentReads: [{ documentIds: ['binding-gone'] }],
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('"u1"');
    expect(rendered).toContain('EARLIER ANSWER');
    expect(result.metadata.contextReplaySnapshot?.historyStartId).toBeUndefined();
  });

  it('does not reset group history when another member holds a live binding or deleted its own document', async () => {
    const liveRead = {
      apiName: 'readDocument',
      arguments: '{"id":"docs_shared"}',
      id: 'call_live',
      identifier: 'lobe-agent-documents',
      type: 'builtin',
    };
    const deletedRead = {
      apiName: 'readDocument',
      arguments: '{"id":"docs_member_gone"}',
      id: 'call_gone',
      identifier: 'lobe-agent-documents',
      type: 'builtin',
    };
    const messages = [
      user('u1'),
      {
        id: 'a-member',
        agentId: 'agt_member',
        content: '',
        role: 'assistant',
        tools: [liveRead, deletedRead],
      },
      {
        id: 't-live',
        agentId: 'agt_member',
        content: 'LIVE MEMBER DOC BODY',
        plugin: liveRead,
        role: 'tool',
        tool_call_id: 'call_live',
      },
      {
        id: 't-gone',
        agentId: 'agt_member',
        content: 'DELETED MEMBER DOC BODY',
        plugin: deletedRead,
        role: 'tool',
        tool_call_id: 'call_gone',
      },
      { id: 'a-reply', content: 'EARLIER GROUP REPLY', role: 'assistant' },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        actorId: 'agt_supervisor',
        invocationId: 'a3',
      },
      messages,
      revokedDocumentReads: [
        { documentIds: ['docs_shared', 'docs_unrelated'] },
        { agentId: 'agt_member', documentIds: ['docs_member_gone'] },
      ],
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('EARLIER GROUP REPLY');
    expect(rendered).toContain('LIVE MEMBER DOC BODY');
    expect(rendered).not.toContain('DELETED MEMBER DOC BODY');
    expect(rendered).toContain('revoked_document_content');
  });

  it('keeps history when a deleted read inside a compressed group was already withheld before summarizing', async () => {
    const bindingId = '3f2c4b1a-0000-4000-8000-000000000002';
    const read = {
      apiName: 'readDocument',
      arguments: JSON.stringify({ id: bindingId }),
      id: 'call_old',
      identifier: 'lobe-agent-documents',
      type: 'builtin',
    };
    const messages = [
      {
        id: 'g1',
        content: 'CLEAN SUMMARY WITHOUT DELETED DOC',
        role: 'compressedGroup',
        metadata: { withheldDocumentReads: [bindingId] },
        compressedMessages: [
          user('u1'),
          {
            id: 'a-old',
            agentId: 'agt_1',
            content: '',
            role: 'assistant',
            tools: [read],
            metadata: {
              contextReplay: {
                changes: [],
                invocationId: 'a-old',
                sessionKey: 'x',
                sourceIds: [`document-read:${bindingId}`],
                version: 1,
              },
            },
          },
          {
            id: 't-old',
            agentId: 'agt_1',
            content: 'DELETED AGENT DOC BODY',
            plugin: read,
            role: 'tool',
            tool_call_id: 'call_old',
          },
        ],
      },
      user('u2'),
    ] as unknown as UIChatMessage[];
    const result = await run({
      contextReplay: {
        actorId: 'agt_1',
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === `document-read:${bindingId}`),
      },
      messages,
    });
    const rendered = JSON.stringify(result.messages);
    expect(rendered).toContain('CLEAN SUMMARY WITHOUT DELETED DOC');
    expect(rendered).toContain('"u2"');
  });
});
