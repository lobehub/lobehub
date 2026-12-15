import { describe, expect, it } from 'vitest';

import { toPublicFollowList } from './followList';

const fullAccount = {
  avatarUrl: 'https://example.com/a.png',
  clerkId: 'user_abc',
  createdAt: '2026-01-01T00:00:00.000Z',
  displayName: 'Alice',
  email: 'alice@example.com',
  id: 7,
  meta: { foo: 'bar' },
  namespace: 'alice',
  userName: 'alice',
};

describe('toPublicFollowList', () => {
  it('keeps only display fields for each user in `data`', () => {
    const result = toPublicFollowList({ data: [fullAccount], totalCount: 1 });

    expect(result).toEqual({
      data: [
        {
          avatarUrl: 'https://example.com/a.png',
          createdAt: '2026-01-01T00:00:00.000Z',
          displayName: 'Alice',
          id: 7,
          namespace: 'alice',
          userName: 'alice',
        },
      ],
      totalCount: 1,
    });
  });

  it('handles paginated `items` responses and keeps pagination fields', () => {
    const result = toPublicFollowList({
      currentPage: 2,
      extra: 'dropped',
      items: [{ ...fullAccount, avatarUrl: undefined, displayName: undefined }],
      pageSize: 10,
      totalCount: 11,
      totalPages: 2,
    });

    expect(result).toEqual({
      currentPage: 2,
      items: [
        {
          avatarUrl: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          displayName: null,
          id: 7,
          namespace: 'alice',
          userName: 'alice',
        },
      ],
      pageSize: 10,
      totalCount: 11,
      totalPages: 2,
    });
  });

  it('never passes through account-only fields', () => {
    const serialized = JSON.stringify(toPublicFollowList({ data: [fullAccount] }));

    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('user_abc');
    expect(serialized).not.toContain('meta');
  });

  it('tolerates empty or malformed responses', () => {
    expect(toPublicFollowList(undefined)).toEqual({});
    expect(toPublicFollowList({ data: [null, 1, fullAccount] }).data).toHaveLength(1);
  });
});
