import { PolicyLoad } from '@lobechat/agent-templates';
import { describe, expect, it } from 'vitest';

import { filterRules, isConfigurable } from './filterRules';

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

describe('filterRules', () => {
  const documents = [
    doc('Weekly report'),
    doc('Decisions', PolicyLoad.ALWAYS, 'private'),
    doc('Glossary', PolicyLoad.ALWAYS),
    doc('Salary notes', PolicyLoad.PROGRESSIVE, 'private'),
  ];
  const titles = (filter: Parameters<typeof filterRules>[1]) =>
    filterRules(documents, filter).map(({ title }) => title);

  it('lists always-loaded documents first and keeps the order within each group', () => {
    expect(titles({ keyword: '' })).toEqual([
      'Decisions',
      'Glossary',
      'Weekly report',
      'Salary notes',
    ]);
  });

  it('combines the search with both column filters', () => {
    expect(titles({ audience: 'private', keyword: '' })).toEqual(['Decisions', 'Salary notes']);
    expect(titles({ keyword: '', mode: 'always' })).toEqual(['Decisions', 'Glossary']);
    expect(titles({ audience: 'private', keyword: ' SALARY ', mode: 'progressive' })).toEqual([
      'Salary notes',
    ]);
    expect(titles({ audience: 'all', keyword: 'salary' })).toEqual([]);
  });
});
