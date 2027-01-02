import type { DocumentCommentThread } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handoffActions, handoffOf, remainingHandoff, useHandoffStore } from './handoffStore';

const identity = vi.hoisted(() => ({ scope: 'user-1:ws-1' }));

vi.mock('@/libs/replica', () => ({ cacheScope: { get: () => identity.scope } }));

const pending = (documentId = 'doc-1') =>
  handoffOf(documentId, identity.scope)(useHandoffStore.getState());
const thread = (id: string, replyCount = 0, deletedAt: Date | null = null) =>
  ({ replyCount, root: { deletedAt, id } }) as DocumentCommentThread;

describe('comments not given to the agent', () => {
  beforeEach(() => {
    identity.scope = 'user-1:ws-1';
    useHandoffStore.setState({ handoff: {} });
  });

  it('counts a thread I wrote in twice once, apart by document', () => {
    handoffActions.mark('doc-1', 'root-1');
    handoffActions.mark('doc-1', 'root-1');
    handoffActions.mark('doc-2', 'root-2');

    expect(pending()).toEqual(['root-1']);
    handoffActions.unmark('doc-1', ['root-1']);
    expect(pending()).toEqual([]);
    expect(pending('doc-2')).toEqual(['root-2']);
  });

  it('keeps what one account left open from the next one in the same browser', () => {
    handoffActions.mark('doc-1', 'root-1');

    identity.scope = 'user-2:ws-1';
    expect(pending()).toEqual([]);

    identity.scope = 'user-1:ws-1';
    expect(pending()).toEqual(['root-1']);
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
