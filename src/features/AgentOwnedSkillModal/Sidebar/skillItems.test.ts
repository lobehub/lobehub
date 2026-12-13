import { describe, expect, it } from 'vitest';

import {
  filterSkillItems,
  groupSkillItemsByAgent,
  groupSkillItemsByUser,
  listSkillOwners,
  toSkillItems,
} from './skillItems';

const row = (
  agentId: string,
  names: { name?: string | null; title?: string | null },
  id: string,
  agentUserId = 'u-ada',
) => ({
  agentAvatar: null,
  agentBackgroundColor: null,
  agentId,
  agentName: names.name ?? null,
  agentTitle: names.title ?? null,
  agentUserId,
  description: '',
  id,
  name: id,
  updatedAt: new Date(),
});

const items = toSkillItems(
  [
    row('a', { name: 'Ada', title: 'Writer' }, 'weekly-report'),
    row('a', { name: 'Ada', title: 'Writer' }, 'triage'),
    row('b', { title: 'Reviewer' }, 'release-notes', 'u-zoe'),
    row('c', {}, 'seo-report', 'u-gone'),
  ],
  'Untitled',
);

describe('toSkillItems', () => {
  it('keeps the server order and labels each agent by name, then title, then the fallback', () => {
    expect(items.map((i) => [i.id, i.agentName])).toEqual([
      ['weekly-report', 'Ada'],
      ['triage', 'Ada'],
      ['release-notes', 'Reviewer'],
      ['seo-report', 'Untitled'],
    ]);
  });
});

describe('listSkillOwners', () => {
  it('lists each agent once, in first-seen order, with its skill count', () => {
    expect(listSkillOwners(items).map((o) => [o.agentId, o.count])).toEqual([
      ['a', 2],
      ['b', 1],
      ['c', 1],
    ]);
  });
});

describe('filterSkillItems', () => {
  const ids = (filter: Parameters<typeof filterSkillItems>[1]) =>
    filterSkillItems(items, filter).map((i) => i.id);

  it('keeps every row without a filter', () => {
    expect(ids({ keyword: '  ' })).toHaveLength(4);
  });

  it('matches the keyword against the skill and the agent name, ignoring case', () => {
    expect(ids({ keyword: 'REPORT' })).toEqual(['weekly-report', 'seo-report']);
    expect(ids({ keyword: 'review' })).toEqual(['release-notes']);
  });

  it('narrows to one agent, combined with the keyword', () => {
    expect(ids({ agentId: 'a', keyword: '' })).toEqual(['weekly-report', 'triage']);
    expect(ids({ agentId: 'a', keyword: 'tri' })).toEqual(['triage']);
  });
});

describe('groupSkillItemsByAgent', () => {
  it('sections the rows per agent in server order, keeping the row order inside', () => {
    expect(groupSkillItemsByAgent(items).map((g) => [g.key, g.skills.map((s) => s.id)])).toEqual([
      ['agent:a', ['weekly-report', 'triage']],
      ['agent:b', ['release-notes']],
      ['agent:c', ['seo-report']],
    ]);
  });
});

describe('groupSkillItemsByUser', () => {
  const names: Record<string, string> = { 'u-ada': 'Ada', 'u-zoe': 'Aaron' };

  it('sections the rows per agent creator by name, unresolved creators last in one section', () => {
    const groups = groupSkillItemsByUser(
      [...items, ...toSkillItems([row('d', { name: 'Dee' }, 'ghost', 'u-other')], 'Untitled')],
      (userId) => names[userId],
    );

    expect(groups.map((g) => [g.key, g.skills.map((s) => s.id)])).toEqual([
      ['user:u-zoe', ['release-notes']],
      ['user:u-ada', ['weekly-report', 'triage']],
      ['user:unknown', ['seo-report', 'ghost']],
    ]);
  });
});
