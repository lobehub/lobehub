import { describe, expect, it } from 'vitest';

import { lostOnlyDeletedLibraries, mayHoldLibraryText } from './deletedLibraries';

/** An answer of the running turn that is only in memory. */
const unstored = (name: string) => ({
  role: 'assistant',
  tool_calls: [{ function: { arguments: '{}', name }, id: 'call', type: 'function' }],
});
const calling = (identifier: string, apiName: string) => ({
  agentId: 'agent',
  role: 'assistant',
  tools: [{ apiName, arguments: '{}', id: 'call', identifier, type: 'builtin' }],
});

describe('mayHoldLibraryText', () => {
  it.each([
    ['words of the user', { content: 'Hello', role: 'user' }],
    ['an answer of the agent', { agentId: 'agent', content: 'Hello', role: 'assistant' }],
    ['the deletion', calling('builtin-knowledge-base', 'deleteKnowledgeBase')],
    ['the deletion by its former name', calling('lobe-knowledge-base', 'deleteKnowledgeBase')],
    ['the deletion by the document tool', calling('lobe-agent-documents', 'deleteKnowledgeBase')],
    ['a tool without access to libraries', calling('lobe-calculator', 'evaluate')],
    ['a question', calling('builtin-user-interaction', 'askUserQuestion')],
    ['a question by its former name', calling('lobe-user-interaction', 'askUserQuestion')],
    ['the deletion in memory', unstored('builtin-knowledge-base____deleteKnowledgeBase')],
    [
      'a grouped answer',
      {
        agentId: 'agent',
        children: [
          {
            ...calling('builtin-knowledge-base', 'listKnowledgeBases'),
            role: undefined,
            tasks: [],
          },
        ],
        role: 'assistantGroup',
      },
    ],
  ])('is false for %s', (_, message) => {
    expect(mayHoldLibraryText(message, 'agent')).toBe(false);
  });

  it.each([
    ['a search', calling('builtin-knowledge-base', 'searchKnowledgeBase')],
    ['a read by the former name', calling('lobe-knowledge-base', 'readKnowledge')],
    ['a look at a library', calling('builtin-knowledge-base', 'viewKnowledgeBase')],
    ['a document that was written to it', calling('builtin-knowledge-base', 'createDocument')],
    ['a read of an agent document', calling('lobe-agent-documents', 'readDocument')],
    ['a search in memory', unstored('builtin-knowledge-base____searchKnowledgeBase____builtin')],
    ['a call in memory with a shortened name', unstored('MD5HASH_1a2b3c')],
    ['a tool nobody listed', calling('some-connector', 'deleteKnowledgeBase')],
    ['a name every object has', calling('constructor', 'name')],
    ['the result of a search', { plugin: { apiName: 'search', identifier: 'x' }, role: 'tool' }],
    ['a result of no known tool', { content: 'Text', role: 'tool' }],
    ['another member', { agentId: 'other', content: 'Text', role: 'assistant' }],
    ['a message another agent sent', { metadata: { agentSender: { id: 'x' } }, role: 'user' }],
    ['the end of a background task', { metadata: { signal: { type: 'x' } }, role: 'assistant' }],
    ['a summary', { content: 'Text', role: 'compressedGroup' }],
    ['parallel agents', { members: [{ role: 'assistant' }], role: 'agentCouncil' }],
    ['retrieved text', { chunksList: [{ id: 'chunk' }], content: 'Text', role: 'user' }],
    [
      'context stored in a message',
      { content: 'Hi <!-- SYSTEM CONTEXT (NOT PART OF USER QUERY) --> Text', role: 'user' },
    ],
    [
      'a search in a grouped answer',
      {
        agentId: 'agent',
        children: [
          { ...calling('builtin-knowledge-base', 'searchKnowledgeBase'), role: undefined },
        ],
        role: 'assistantGroup',
      },
    ],
    ['a message without a role', { content: 'Text' }],
  ])('is true for %s', (_, message) => {
    expect(mayHoldLibraryText(message, 'agent')).toBe(true);
  });
});

describe('lostOnlyDeletedLibraries', () => {
  const deleted = async (ids: string[]) => ids.filter((id) => id === 'knowledgeBase:gone');

  it.each([
    [['knowledgeBase:gone'], true],
    [['knowledgeBase:gone', 'knowledgeBase:closed'], false],
    [['knowledgeBase:gone', 'file:gone'], false],
    [[], false],
  ])('%j: %s', async (revoked, expected) => {
    expect(await lostOnlyDeletedLibraries(revoked, deleted)).toBe(expected);
  });

  it('is false for a host that cannot tell, and fails when the lookup does', async () => {
    expect(await lostOnlyDeletedLibraries(['knowledgeBase:gone'])).toBe(false);
    await expect(
      lostOnlyDeletedLibraries(['knowledgeBase:gone'], async () => {
        throw new Error('database unavailable');
      }),
    ).rejects.toThrow('database unavailable');
  });
});
