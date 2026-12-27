import type { DocumentCommentThread } from '@lobechat/types';
import { beforeEach, describe, expect, it } from 'vitest';

import { handoffActions, handoffOf, remainingHandoff, useHandoffStore } from './handoffStore';

const pending = (documentId = 'doc-1') => handoffOf(documentId)(useHandoffStore.getState());
const thread = (id: string, replyCount = 0, deletedAt: Date | null = null) =>
  ({ replyCount, root: { deletedAt, id } }) as DocumentCommentThread;

describe('comments not given to the agent', () => {
  beforeEach(() => useHandoffStore.setState({ handoff: {} }));

  it('counts a thread I wrote in twice once, apart by document', () => {
    handoffActions.mark('doc-1', 'root-1');
    handoffActions.mark('doc-1', 'root-1');
    handoffActions.mark('doc-2', 'root-2');

    expect(pending()).toEqual(['root-1']);
    handoffActions.unmark('doc-1', ['root-1']);
    expect(useHandoffStore.getState().handoff).toEqual({ 'doc-2': ['root-2'] });
  });

  it('leaves out a deleted comment unless people answered it', () => {
    const threads = [thread('a'), thread('b', 0, new Date()), thread('c', 2, new Date())];

    expect(remainingHandoff(['a', 'b', 'c'], { allLoaded: false, threads })).toEqual(['a', 'c']);
  });

  it('counts a comment on a page not loaded yet, and drops it once all are loaded', () => {
    expect(remainingHandoff(['far'], { allLoaded: false, threads: [] })).toEqual(['far']);
    expect(remainingHandoff(['far'], { allLoaded: true, threads: [] })).toEqual([]);
  });
});
