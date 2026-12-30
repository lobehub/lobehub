import { describe, expect, it } from 'vitest';

import { collectNamedDocumentIds, matchDocumentIds } from './namedDocumentIds';

const uuid = '0b0c7a7e-5a3c-4a37-9c53-1f6f6f1f2a3b';

describe('matchDocumentIds', () => {
  it('keeps the case of docs_ and file_ ids and lower-cases binding ids', () => {
    expect(matchDocumentIds(`docs_AbC1 ${uuid.toUpperCase()}\nfile_XyZ9, docs_AbC1`)).toEqual([
      'docs_AbC1',
      uuid,
      'file_XyZ9',
    ]);
  });
});

describe('collectNamedDocumentIds', () => {
  it('reads tool rows and grouped tool calls, and nothing the user or model wrote', () => {
    const ids = collectNamedDocumentIds([
      { content: 'docs_FromUser', id: 'u1', role: 'user' },
      {
        content: 'docs_FromModel',
        id: 'g1',
        metadata: { contextReplay: { sourceIds: ['document:docs_FromSnapshot'] } },
        role: 'assistantGroup',
        children: [
          {
            id: 'a1',
            tools: [
              {
                apiName: 'searchKnowledgeBase',
                arguments: '{}',
                result: { content: '<chunk fileId="file_InGroup">', state: { id: uuid } },
              },
            ],
          },
        ],
      },
      {
        id: 'c1',
        role: 'compressedGroup',
        compressedMessages: [{ content: 'docs_Compressed', id: 't0', role: 'tool' }],
      },
      {
        content: 'docs_InContent',
        id: 't1',
        plugin: { arguments: '{"id":"docs_InArguments"}' },
        pluginState: { documents: [{ documentId: 'docs_InState' }] },
        role: 'tool',
      },
    ]);
    expect(ids).toEqual([
      'file_InGroup',
      uuid,
      'docs_Compressed',
      'docs_InContent',
      'docs_InArguments',
      'docs_InState',
    ]);
  });
});
