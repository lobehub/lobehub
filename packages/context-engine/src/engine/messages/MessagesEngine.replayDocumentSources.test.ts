import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { AgentContextDocument } from '../../providers/AgentDocumentInjector';
import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const user = (id: string, content = id) => ({ content, id, role: 'user' }) as UIChatMessage;

/** A progressive document; a higher index is more recently updated. */
const progressive = (
  index: number,
  overrides: Partial<AgentContextDocument> = {},
): AgentContextDocument => ({
  content: '',
  contentCharCount: 1200,
  filename: `doc-${index}.md`,
  id: `binding-${index}`,
  policyLoad: 'progressive',
  title: `Doc ${index}`,
  updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000),
  ...overrides,
});
const always = (id: string, overrides: Partial<AgentContextDocument> = {}) =>
  ({
    content: `BODY OF ${id}`,
    filename: `${id}.md`,
    id,
    policyLoad: 'always',
    title: id,
    ...overrides,
  }) satisfies AgentContextDocument;
const many = (count: number) => Array.from({ length: count }, (_, index) => progressive(index));

const run = async (
  overrides: Partial<MessagesEngineParams> = {},
  isRevoked: (source: string) => boolean = () => false,
) => {
  const validateSources = vi.fn(async (ids: string[]) => ids.filter(isRevoked));
  const result = await new MessagesEngine({
    messages: [user('u1')],
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'role',
    ...overrides,
    contextReplay: { invocationId: 'a1', validateSources, ...overrides.contextReplay },
  }).process();
  const snapshot = result.metadata.contextReplaySnapshot!;
  const checked = validateSources.mock.calls.flatMap(([ids]) => ids);
  return {
    checkedDocuments: checked.filter((id) => id.startsWith('document:')),
    result,
    snapshot,
    snapshotDocuments: snapshot.sourceIds.filter((id) => id.startsWith('document:')),
    text: JSON.stringify(result.messages),
    validateSources,
  };
};

describe('agent documents recorded as replay sources', () => {
  it('checks and stores the same number of documents however many the agent has', async () => {
    const small = await run({ agentDocuments: many(200) });
    const large = await run({ agentDocuments: many(20_000) });

    expect(small.checkedDocuments).toHaveLength(100);
    expect(large.checkedDocuments).toHaveLength(100);
    expect(large.validateSources).toHaveBeenCalledTimes(1);
    expect(large.snapshotDocuments).toHaveLength(100);
    const size = (value: unknown) => JSON.stringify(value).length;
    // Ids and titles grow by a few characters; the lists do not.
    expect(size(large.snapshot)).toBeLessThan(size(small.snapshot) * 1.2);
  });

  it('records exactly the documents the index lists', async () => {
    const { checkedDocuments, text } = await run({ agentDocuments: many(130) });
    const listed = [...text.matchAll(/binding-\d+/g)].map(([id]) => `document:${id}`);

    expect(new Set(checkedDocuments)).toEqual(new Set(listed));
    expect(checkedDocuments).toContain('document:binding-129');
    expect(checkedDocuments).not.toContain('document:binding-0');
  });

  it('records none of the documents inside a collapsed folder, nor the folder', async () => {
    const inFolder = Array.from({ length: 500 }, (_, index) =>
      progressive(index, { folderTitle: 'Archive', parentId: 'docs_folder', parentKind: 'folder' }),
    );
    const { checkedDocuments, text } = await run({ agentDocuments: inFolder });

    expect(text).toContain('Archive');
    expect(checkedDocuments).toEqual([]);
  });

  it('records full documents at every position and skips what is never injected', async () => {
    const { checkedDocuments, text } = await run({
      agentDocuments: [
        always('before-system', { loadPosition: 'before-system' }),
        always('system-append', { loadPosition: 'system-append' }),
        always('before-user', { loadPosition: 'before-first-user' }),
        always('after-user', { loadPosition: 'after-first-user' }),
        always('context-end', { loadPosition: 'context-end' }),
        always('manual', { loadPosition: 'manual' }),
        always('keyword-hit', { loadRules: { keywords: ['launch'], rule: 'by-keywords' } }),
        always('keyword-miss', { loadRules: { keywords: ['refund'], rule: 'by-keywords' } }),
        progressive(1, { sourceType: 'web' }),
      ],
      messages: [user('u1', 'plan the launch')],
    });

    const injected = [
      'before-system',
      'system-append',
      'before-user',
      'after-user',
      'context-end',
      'keyword-hit',
    ];
    expect(checkedDocuments.toSorted()).toEqual(injected.map((id) => `document:${id}`).toSorted());
    for (const id of injected) expect(text).toContain(`BODY OF ${id}`);
    for (const id of ['manual', 'keyword-miss']) expect(text).not.toContain(`BODY OF ${id}`);
  });

  it('records no agent document in chat mode, where none is injected', async () => {
    const { checkedDocuments, text } = await run({
      agentDocuments: [always('rules'), ...many(3)],
      enableAgentMode: false,
    });
    expect(text).not.toContain('BODY OF rules');
    expect(checkedDocuments).toEqual([]);
  });

  it('records an older document once a change note names it', async () => {
    const { checkedDocuments, text } = await run({
      agentDocumentChanges: {
        u1: [{ contentCharCount: 10, id: 'binding-0', kind: 'edited', title: 'Doc 0' }],
      },
      agentDocuments: many(130),
    });
    expect(text).toContain('binding-0 ');
    expect(checkedDocuments).toContain('document:binding-0');
    expect(checkedDocuments).toHaveLength(101);
  });

  it('withholds a revoked document and does not list an unchecked one in its place', async () => {
    const { checkedDocuments, snapshotDocuments, text } = await run(
      { agentDocuments: [always('rules'), ...many(130)] },
      (source) => source === 'document:rules' || source === 'document:binding-129',
    );

    expect(text).not.toContain('BODY OF rules');
    expect(text).not.toContain('binding-129');
    const listed = [...text.matchAll(/binding-\d+/g)].map(([id]) => `document:${id}`);
    expect(listed).toHaveLength(99);
    for (const source of listed) expect(checkedDocuments).toContain(source);
    expect(snapshotDocuments).not.toContain('document:rules');
    expect(snapshotDocuments).not.toContain('document:binding-129');
  });

  it('withholds the row of a document with nested documents when that document is revoked', async () => {
    const agentDocuments = [0, 1].map((index) =>
      progressive(index, { folderTitle: 'SECRET', parentId: 'docs_Flow', parentKind: 'document' }),
    );
    expect((await run({ agentDocuments })).text).toContain('SECRET');
    const { checkedDocuments, text } = await run(
      { agentDocuments },
      (source) => source === 'document:docs_Flow',
    );
    expect(checkedDocuments).toEqual(['document:docs_Flow']);
    expect(text).not.toContain('SECRET');
  });

  it('records a document a tool named only when it is one of the agent’s listed documents', async () => {
    // Saved tool output and documents created during the run are bindings too, but were never
    // part of the documents a prompt is built from. Recording them would reset the history for
    // the next agent of a group, which does not hold them.
    const { snapshotDocuments } = await run({
      agentDocuments: many(130),
      contextReplay: {
        findHeldDocuments: async () => ({ docs_Archive: ['archive'], docs_Zero: ['binding-0'] }),
        invocationId: 'a2',
      },
      messages: [
        user('u1'),
        {
          content: 'docs_Archive docs_Zero',
          id: 't1',
          plugin: { apiName: 'crawl', identifier: 'web' },
          role: 'tool',
          tool_call_id: 'c1',
        } as unknown as UIChatMessage,
      ],
    });
    expect(snapshotDocuments).toContain('document:binding-0');
    expect(snapshotDocuments).not.toContain('document:archive');
  });

  it('keeps later and unrelated results of a run whose earlier answers were dropped', async () => {
    const result = (id: string, documentId: string, identifier = 'builtin-knowledge-base') =>
      ({
        content: `RESULT ${id} ${documentId}`,
        id,
        plugin: { apiName: 'searchKnowledgeBase', identifier },
        role: 'tool',
        tool_call_id: `call-${id}`,
      }) as unknown as UIChatMessage;
    const call = (id: string, tool: string, invalidated: boolean) =>
      ({
        content: `CALL ${id}`,
        id,
        metadata: {
          contextReplay: {
            changes: [],
            invalidated,
            invocationId: id,
            sessionKey: 's',
            sourceIds: [],
            version: 1,
          },
        },
        role: 'assistant',
        tools: [{ apiName: 'searchKnowledgeBase', id: `call-${tool}`, identifier: 'x' }],
      }) as unknown as UIChatMessage;

    const { text } = await run({
      contextReplay: { findHeldDocuments: async () => ({}), invocationId: 'a4' },
      messages: [
        user('u1'),
        call('a0', 't0', false),
        result('t0', '0b0c7a7e-5a3c-4a37-9c53-1f6f6f1f2a3b {"file_path":"/tmp/x"}', 'sandbox'),
        call('a1', 't1', false),
        result('t1', 'docs_Gone'),
        call('a2', 't2', true),
        result('t2', 'docs_Other'),
        call('a3', 't3', false),
        result('t3', 'docs_Library'),
      ],
    });

    // `a2` answered from a revoked document, and `t1` names one that is no longer the agent's.
    expect(text).toContain('RESULT t0');
    expect(text).not.toContain('RESULT t1');
    expect(text).not.toContain('RESULT t2');
    expect(text).toContain('RESULT t3');
  });

  it('drops the history that depended on an injected document once it is revoked', async () => {
    const agentDocuments = [always('rules'), ...many(130)];
    const first = await run({ agentDocuments });
    const messages = [
      user('u1'),
      {
        content: 'ANSWER FROM RULES',
        id: 'a1',
        metadata: { contextReplay: first.snapshot },
        role: 'assistant',
      } as unknown as UIChatMessage,
      user('u2', 'continue'),
    ];
    const next = (revoked?: string) =>
      run(
        {
          agentDocuments: agentDocuments.filter((doc) => `document:${doc.id}` !== revoked),
          contextReplay: { invocationId: 'a2' },
          messages,
        },
        (source) => source === revoked,
      );

    expect((await next()).text).toContain('ANSWER FROM RULES');
    const after = await next('document:rules');
    expect(after.text).not.toContain('ANSWER FROM RULES');
    expect(after.text).not.toContain('BODY OF rules');
    expect(after.text).toContain('continue');
  });
});
