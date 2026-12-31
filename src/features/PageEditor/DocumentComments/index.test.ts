import type { DocumentCommentItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { isListHiddenWhileEmpty, listThreadOwnsFocusMiss, resolveListThreadFocus } from './index';
import type { DocumentCommentFocus } from './useDocumentCommentDeepLink';

const focus: DocumentCommentFocus = {
  commentId: 'root-1',
  rootCommentId: 'root-1',
  scroll: true,
  token: 1,
};

describe('resolveListThreadFocus', () => {
  it('returns undefined for a root the focus does not target', () => {
    expect(resolveListThreadFocus(focus, new Set(), 'root-2')).toBeUndefined();
  });

  it('returns undefined when there is no focus at all', () => {
    expect(resolveListThreadFocus(undefined, new Set(['root-1']), 'root-1')).toBeUndefined();
  });

  it('passes the focus through unchanged when the gutter has no copy of this thread', () => {
    expect(resolveListThreadFocus(focus, new Set(), 'root-1')).toEqual(focus);
  });

  it('suppresses the scroll when the gutter already shows this thread', () => {
    expect(resolveListThreadFocus(focus, new Set(['root-1']), 'root-1')).toEqual({
      ...focus,
      scroll: false,
    });
  });

  it("leaves an in-body pick's focus (scroll already false) as-is when duplicated in the gutter", () => {
    const pick = { ...focus, scroll: false };

    expect(resolveListThreadFocus(pick, new Set(['root-1']), 'root-1')).toEqual(pick);
  });
});

describe('listThreadOwnsFocusMiss', () => {
  it('lets the flat copy answer for a missing reply when there is no gutter copy', () => {
    expect(listThreadOwnsFocusMiss(new Set(), 'root-1')).toBe(true);
  });

  it('hands that to the gutter copy when it shows the same thread, so it is reported once', () => {
    expect(listThreadOwnsFocusMiss(new Set(['root-1']), 'root-1')).toBe(false);
  });
});

describe('isListHiddenWhileEmpty', () => {
  const personal = {
    anchoredError: undefined,
    documentThreads: {},
    listThreads: [],
    panelAvailable: true,
    pinnedThreadInList: undefined,
    workspaceId: null,
  };

  it('hides the empty section of a personal page beside a comments panel', () => {
    expect(isListHiddenWhileEmpty(personal)).toBe(true);
  });

  it('shows it in a workspace, and where it is the only place to write', () => {
    expect(isListHiddenWhileEmpty({ ...personal, workspaceId: 'ws' })).toBe(false);
    expect(isListHiddenWhileEmpty({ ...personal, panelAvailable: false })).toBe(false);
  });

  it('shows comments, and a failure to load them', () => {
    const thread = { replyCount: 0, root: { id: 'root' } as DocumentCommentItem };
    expect(isListHiddenWhileEmpty({ ...personal, listThreads: [thread] })).toBe(false);
    expect(isListHiddenWhileEmpty({ ...personal, anchoredError: new Error('network') })).toBe(
      false,
    );
  });
});
