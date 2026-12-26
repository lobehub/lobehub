import { describe, expect, it } from 'vitest';

import { PAGE_COLLAB_CRDT_METADATA_KEY, pageCollabCrdtOf } from './pageCollab';

describe('pageCollabCrdtOf', () => {
  it('reads a page that moved to Loro', () => {
    expect(pageCollabCrdtOf({ [PAGE_COLLAB_CRDT_METADATA_KEY]: 'loro' })).toBe('loro');
  });

  it('treats a page without a recorded format, or with an unknown one, as Yjs', () => {
    expect(pageCollabCrdtOf(null)).toBe('yjs');
    expect(pageCollabCrdtOf({})).toBe('yjs');
    expect(pageCollabCrdtOf({ collabCrdt: 'automerge' })).toBe('yjs');
    expect(pageCollabCrdtOf(['loro'])).toBe('yjs');
  });
});
