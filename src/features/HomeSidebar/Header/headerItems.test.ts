import { describe, expect, it } from 'vitest';

import { type NavItem } from '@/hooks/useNavLayout';

import { resolveHeaderItems } from './headerItems';

const item = (key: string, extra: Partial<NavItem> = {}): NavItem => ({
  icon: null,
  key,
  title: key,
  ...extra,
});

describe('resolveHeaderItems', () => {
  it('keeps Home as the only row and moves Search into the header actions', () => {
    const { rows, search } = resolveHeaderItems([item('search'), item('home'), item('tasks')]);

    expect(rows.map((row) => row.key)).toEqual(['home']);
    expect(search?.key).toBe('search');
  });

  it('drops hidden items', () => {
    const { rows, search } = resolveHeaderItems([
      item('search', { hidden: true }),
      item('home', { hidden: true }),
    ]);

    expect(rows).toEqual([]);
    expect(search).toBeUndefined();
  });
});
