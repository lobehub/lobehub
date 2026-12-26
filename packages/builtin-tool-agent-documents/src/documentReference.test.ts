import { describe, expect, it } from 'vitest';

import { matchDocumentRef, normalizeDocumentRef } from './documentReference';

const A = {
  documentId: 'docs_MWkYMvbvzssoyWZ9',
  filename: 'weekly-plan.md',
  id: '2af6eb88-8bdb-468f-887f-620baa394efa',
  title: 'Weekly plan',
};
const B = {
  documentId: 'docs_Zp3uTq8LxRk2VbNa',
  filename: 'b9f1c2.txt',
  id: 'dabe2a4e-9cb1-43c3-a8fc-c5d0cba14fd5',
  title: 'Notes',
};
const match = (ref: string) => matchDocumentRef(ref, [A, B]);

describe('normalizeDocumentRef', () => {
  it.each([
    [` "${A.id}" `, A.id],
    [`agent_document_id="${A.id}"`, A.id],
    [`\`${A.documentId}\`,`, A.documentId],
    [`https://app.lobehub.com/agent/agt_1/docs/MWkYMvbvzssoyWZ9`, A.documentId],
    [`https://app.lobehub.com/resource/library/kb_1/docs/${A.documentId}`, A.documentId],
    [' file_abc ', 'file_abc'],
    [`${A.id} ${B.id}`, `${A.id} ${B.id}`],
  ])('reads %s as %s', (value, expected) => {
    expect(normalizeDocumentRef(value)).toBe(expected);
  });
});

describe('matchDocumentRef', () => {
  it.each([
    ['wrong characters', '2af6eb88-8bdb-468f-887f-620baa394e0b'],
    ['a dropped character', '2af6eb88-8bdb-468f-87f-620baa394efa'],
    ['a cut id', '2af6eb88-8bdb'],
    ['a shortened id', '2af6eb88…394efa'],
    ['no dashes', '2af6eb888bdb468f887f620baa394efa'],
    ['the wrong case', 'docs_mwkymvbvzssoywz9'],
    ['a title', 'weekly PLAN'],
    ['a path', './notes/weekly-plan.md'],
  ])('finds the document behind %s', (_, ref) => {
    expect(match(ref)).toEqual([A]);
  });

  it('does not match other ids, short fragments or part of a title', () => {
    for (const ref of [
      '2af6eb99-0000-4000-8000-620baa394efa',
      '2af6',
      '…',
      'docs_',
      'Weekly',
      'tpc_MWkYMvbvzsso',
      '',
    ])
      expect(match(ref)).toEqual([]);
  });

  it('returns every document a title belongs to', () => {
    expect(matchDocumentRef('Notes', [B, { ...A, title: 'Notes' }])).toHaveLength(2);
  });
});
