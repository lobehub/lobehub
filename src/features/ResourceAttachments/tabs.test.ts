import { describe, expect, it } from 'vitest';

import type { AttachmentCounts } from '@/database/repositories/fileAttachments';

import { attachmentSections, ownerCategory, parseAttachmentTab } from './tabs';

const empty = { count: 0, size: 0 };
const counts = (filled: Partial<AttachmentCounts>): AttachmentCounts => ({
  all: empty,
  avatar: empty,
  channel: empty,
  chat: empty,
  document: empty,
  generation: empty,
  other: empty,
  ...filled,
});

describe('parseAttachmentTab', () => {
  it('opens the tab a known value names, and 全部 for anything else', () => {
    expect(parseAttachmentTab('channel')).toBe('channel');
    expect(parseAttachmentTab(null)).toBe('all');
    expect(parseAttachmentTab('other')).toBe('all');
    expect(parseAttachmentTab('library')).toBe('all');
  });
});

describe('attachmentSections', () => {
  it('lists only categories that hold files, in tab order with other last', () => {
    expect(
      attachmentSections(
        counts({
          generation: { count: 2, size: 9 },
          other: { count: 1, size: 3 },
          chat: { count: 4, size: 1 },
        }),
      ),
    ).toEqual(['chat', 'generation', 'other']);
  });

  it('lists nothing when there are no attachments', () => {
    expect(attachmentSections(counts({}))).toEqual([]);
  });
});

describe('ownerCategory', () => {
  it('names the category a file lists under, and none for library material', () => {
    expect(ownerCategory('message')).toBe('chat');
    expect(ownerCategory('channel_message')).toBe('channel');
    expect(ownerCategory('avatar')).toBe('avatar');
    expect(ownerCategory('library')).toBeUndefined();
    expect(ownerCategory(null)).toBeUndefined();
  });
});
