import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { findCompressedBackfillTarget } from './useDeepLinkCompressedBackfill';

const makeGroup = (overrides: Partial<UIChatMessage> = {}): UIChatMessage =>
  ({
    compressedMessages: [{ id: 'recent_1', role: 'user' }],
    compressedOmittedIds: ['old_1', 'old_2'],
    content: 'summary',
    createdAt: 0,
    id: 'cg_1',
    role: 'compressedGroup',
    updatedAt: 0,
    ...overrides,
  }) as UIChatMessage;

describe('findCompressedBackfillTarget', () => {
  it('returns the compressed group holding an omitted target message', () => {
    expect(findCompressedBackfillTarget([makeGroup()], {}, 'old_1')).toEqual({
      groupId: 'cg_1',
      loadedCount: 0,
    });
  });

  it('stops once the target member is already loaded', () => {
    const pages = {
      cg_1: {
        messages: [{ id: 'old_1', role: 'user' } as UIChatMessage],
        nextUntilId: 'old_2',
      },
    };
    expect(findCompressedBackfillTarget([makeGroup()], pages, 'old_1')).toBeUndefined();
  });

  it('returns undefined when no further page exists or target is unrelated', () => {
    const exhausted = {
      cg_1: {
        messages: [],
        nextUntilId: undefined,
      },
    };
    expect(findCompressedBackfillTarget([makeGroup()], exhausted, 'old_1')).toBeUndefined();
    expect(findCompressedBackfillTarget([makeGroup()], {}, 'other')).toBeUndefined();
  });
});
