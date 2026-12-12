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
  it('places Search right below Home', () => {
    const { rows } = resolveHeaderItems([item('search'), item('home'), item('tasks')]);

    expect(rows.map((row) => row.key)).toEqual(['home', 'search']);
  });

  it('drops hidden items', () => {
    const { rows } = resolveHeaderItems([
      item('search', { hidden: true }),
      item('home', { hidden: true }),
    ]);

    expect(rows).toEqual([]);
  });
});
