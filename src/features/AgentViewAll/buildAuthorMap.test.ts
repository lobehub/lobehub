import { describe, expect, it } from 'vitest';

import { type AuthorMember, buildAuthorMap } from './buildAuthorMap';

const member = (userId: string, fullName: string, deletedAt: Date | null = null): AuthorMember =>
  ({
    deletedAt,
    userId,
    user: { avatar: `${userId}.png`, fullName },
  }) as unknown as AuthorMember;

const fmt = (name: string) => `${name} (left)`;

describe('buildAuthorMap', () => {
  it('keeps current members as they are', () => {
    const active = [member('u1', 'Ann')];
    expect(buildAuthorMap(active, active, fmt).get('u1')).toEqual({
      avatar: 'u1.png',
      name: 'Ann',
    });
  });

  it('resolves a member who left to their name and avatar, marked as left', () => {
    const active = [member('u1', 'Ann')];
    const all = [...active, member('u2', 'Bob', new Date())];
    expect(buildAuthorMap(active, all, fmt).get('u2')).toEqual({
      avatar: 'u2.png',
      leftName: 'Bob',
      name: 'Bob (left)',
    });
  });

  it('does not mark a member who rejoined as left', () => {
    const active = [member('u2', 'Bob')];
    const all = [member('u2', 'Bob', new Date()), ...active];
    const author = buildAuthorMap(active, all, fmt).get('u2');
    expect(author?.name).toBe('Bob');
    expect(author?.leftName).toBeUndefined();
  });
});
