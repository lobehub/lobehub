import { PolicyLoad } from '@lobechat/agent-templates';
import { describe, expect, it } from 'vitest';

import { filterRules, isConfigurable, orderRules } from './filterRules';

const doc = (
  title: string,
  policyLoad: PolicyLoad = PolicyLoad.PROGRESSIVE,
  audience: 'all' | 'private' = 'all',
) => ({ audience, filename: `${title}.md`, policyLoad, title });

describe('isConfigurable', () => {
  const base = {
    category: 'document' as const,
    isFolder: false,
    policyLoad: PolicyLoad.PROGRESSIVE,
  };

  it('keeps documents and web pages', () => {
    expect(isConfigurable(base)).toBe(true);
    expect(isConfigurable({ ...base, category: 'web' })).toBe(true);
  });

  it('leaves out folders, skills and disabled documents', () => {
    expect(isConfigurable({ ...base, isFolder: true })).toBe(false);
    expect(isConfigurable({ ...base, category: 'skill' })).toBe(false);
    expect(isConfigurable({ ...base, policyLoad: PolicyLoad.DISABLED })).toBe(false);
  });
});

describe('orderRules', () => {
  const row = (id: string, policyLoad: PolicyLoad = PolicyLoad.PROGRESSIVE) => ({ id, policyLoad });
  const ids = (documents: ReturnType<typeof row>[], shown: string[] = []) =>
    orderRules(documents, shown).map(({ id }) => id);

  it('lists always-loaded documents first and keeps the order within each group', () => {
    expect(
      ids([row('a'), row('b', PolicyLoad.ALWAYS), row('c'), row('d', PolicyLoad.ALWAYS)]),
    ).toEqual(['b', 'd', 'a', 'c']);
  });

  it('keeps rows in place after a save moved the document up in the list', () => {
    expect(ids([row('c', PolicyLoad.ALWAYS), row('a'), row('b')], ['a', 'b', 'c'])).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('puts documents that appear later above the rows on screen', () => {
    expect(ids([row('new'), row('b'), row('a')], ['a', 'b'])).toEqual(['new', 'a', 'b']);
  });
});

describe('filterRules', () => {
  const documents = [
    doc('Weekly report'),
    doc('Decisions', PolicyLoad.ALWAYS, 'private'),
    doc('Glossary', PolicyLoad.ALWAYS),
    doc('Salary notes', PolicyLoad.PROGRESSIVE, 'private'),
  ];
  const titles = (filter: Parameters<typeof filterRules>[1]) =>
    filterRules(documents, filter).map(({ title }) => title);

  it('combines the search with both column filters', () => {
    expect(titles({ audience: 'private', keyword: '' })).toEqual(['Decisions', 'Salary notes']);
    expect(titles({ keyword: '', mode: 'always' })).toEqual(['Decisions', 'Glossary']);
    expect(titles({ audience: 'private', keyword: ' SALARY ', mode: 'progressive' })).toEqual([
      'Salary notes',
    ]);
    expect(titles({ audience: 'all', keyword: 'salary' })).toEqual([]);
  });
});
