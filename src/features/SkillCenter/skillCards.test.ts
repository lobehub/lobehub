import type { SkillSyncEntry, SkillSyncSnapshot } from '@lobechat/electron-client-ipc';
import type { SkillListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  buildSkillCards,
  countFilters,
  findSkillCard,
  isEverywhere,
  matchesSkill,
  notOnThisComputer,
  plannedAccess,
  sharedAccess,
  syncTargets,
} from './skillCards';

const item = (name: string, extra: Partial<SkillListItem> = {}) =>
  ({
    id: `id-${name}`,
    identifier: `ident-${name}`,
    name,
    source: 'user',
    ...extra,
  }) as SkillListItem;
const entry = (name: string, state: SkillSyncEntry['state'], extra: Partial<SkillSyncEntry> = {}) =>
  ({
    dir: `/home/me/.claude/skills/${name}`,
    id: state === 'local-only' ? undefined : `id-${name}`,
    name,
    state,
    ...extra,
  }) as SkillSyncEntry;
const snapshot = (entries: SkillSyncEntry[], extra: Partial<SkillSyncSnapshot> = {}) =>
  ({
    agents: ['claude-code', 'cursor'],
    autoSync: false,
    entries,
    history: [],
    problems: [],
    ...extra,
  }) as SkillSyncSnapshot;

describe('buildSkillCards', () => {
  it('lists a skill once, wherever it is, with what waits for a decision first', () => {
    const cards = buildSkillCards(
      [item('deploy', { title: 'Zebra' }), item('notes'), item('weekly')],
      snapshot([
        entry('deploy', 'conflict'),
        entry('notes', 'cloud-changes'),
        entry('weekly', 'cloud-only', { dir: undefined }),
        entry('draft', 'local-only', { title: 'A draft' }),
      ]),
      { 'agent-1': ['ident-deploy'], 'agent-2': ['something-else'] },
    );

    expect(cards.map(({ status, title }) => [title, status])).toEqual([
      ['Zebra', 'conflict'],
      ['A draft', 'localOnly'],
      ['notes', 'cloudChanges'],
      ['weekly', 'cloudOnly'],
    ]);
    expect(cards[0].assistantIds).toEqual(['agent-1']);
    expect(countFilters(cards)).toEqual({ all: 4, changes: 1, cloud: 1, decide: 1, local: 1 });
    // A skill that is not on this computer still offers the agents found here.
    expect(cards[3].agents.map(({ id }) => id)).toEqual(['claude-code', 'cursor']);
  });

  it('says a change is there although auto sync will carry it by itself', () => {
    const [card] = buildSkillCards(
      [item('notes')],
      snapshot([entry('notes', 'local-changes')], { autoSync: true }),
    );
    expect(card).toMatchObject({ status: 'localChanges', view: {} });
  });

  it('claims nothing about this computer where it takes no part', () => {
    const [card] = buildSkillCards([item('notes')], undefined);
    expect(card.status).toBeUndefined();
    expect(card.agents).toEqual([]);
  });

  it('keeps a folder that only shares a name apart from the library skill', () => {
    const cards = buildSkillCards(
      [item('deploy')],
      snapshot([
        entry('deploy', 'synced'),
        entry('deploy', 'conflict', { dir: '/other/deploy', shadows: '/home/me/x' }),
      ]),
    );
    expect(new Set(cards.map(({ key }) => key)).size).toBe(2);
  });
});

describe('findSkillCard', () => {
  it('follows a skill that was uploaded while it was open', () => {
    const before = buildSkillCards([], snapshot([entry('draft', 'local-only')]));
    const after = buildSkillCards([item('draft')], snapshot([entry('draft', 'synced')]));
    expect(findSkillCard(after, before[0].key)?.key).toBe('id-draft');
    expect(findSkillCard(after, 'gone')).toBeUndefined();
  });
});

it('matches the title, the name and the description', () => {
  const card = { description: '整理本周进展', name: 'weekly', title: '周报' };
  for (const word of ['周报', 'WEEK', '进展 ', '']) expect(matchesSkill(card, word)).toBe(true);
  expect(matchesSkill(card, 'deploy')).toBe(false);
});

it('plans Cursor along with the agents whose skills it reads', () => {
  expect(plannedAccess(['claude-code', 'codex', 'cursor'], ['codex'])).toEqual([
    { id: 'claude-code', on: false },
    { id: 'codex', on: true },
    { id: 'cursor', lockedBy: 'codex', on: true },
  ]);
  // Claude Code is not on this computer, so nothing reads its folder.
  expect(plannedAccess(['cursor'], ['claude-code'])).toEqual([{ id: 'cursor', on: false }]);
});

it('keeps a skill from agents here only while this computer has nothing of that name', () => {
  const added = notOnThisComputer(
    ['new', 'listed', 'used', 'mine'].map((name) => item(name)),
    snapshot([entry('listed', 'cloud-only'), entry('used', 'synced'), entry('Mine', 'local-only')]),
  );
  expect(added.map(({ name }) => name)).toEqual(['new', 'listed']);
});

it('offers to add an agent until every one has the skill', () => {
  const [card] = buildSkillCards(
    [item('notes')],
    snapshot([entry('notes', 'synced', { agents: [{ id: 'codex', on: true }] })]),
    { a: ['ident-notes'] },
  );
  expect(isEverywhere(card, [{ id: 'a' }])).toBe(true);
  expect(isEverywhere(card, [{ id: 'a' }, { id: 'b' }])).toBe(false);
});

it('shows a switch of several skills as on only when all of them have it', () => {
  const locked = { id: 'cursor', lockedBy: 'claude-code', on: true } as const;
  const cards = buildSkillCards(
    [item('a'), item('b')],
    snapshot([
      entry('a', 'synced', { agents: [{ id: 'claude-code', on: true }, locked] }),
      entry('b', 'synced', {
        agents: [
          { id: 'claude-code', on: false },
          { id: 'cursor', on: true },
        ],
      }),
    ]),
    { one: ['ident-a'], two: ['ident-a', 'ident-b'] },
  );
  expect(sharedAccess(cards)).toEqual({
    agents: [
      { id: 'claude-code', on: false },
      { id: 'cursor', on: true },
    ],
    assistantIds: ['two'],
  });
  expect(sharedAccess([])).toEqual({ agents: [], assistantIds: [] });
});

it('syncs several skills at once without touching the ones waiting for a decision', () => {
  const cards = buildSkillCards(
    [item('deploy'), item('notes'), item('weekly')],
    snapshot([
      entry('deploy', 'conflict'),
      entry('notes', 'cloud-changes'),
      entry('weekly', 'local-changes'),
      entry('draft', 'local-only'),
      entry('old', 'deleted-in-cloud', { id: undefined }),
    ]),
  );
  const { dirs, ids } = syncTargets(cards);
  expect(dirs.toSorted()).toEqual([
    '/home/me/.claude/skills/draft',
    '/home/me/.claude/skills/weekly',
  ]);
  expect(ids).toEqual(['id-notes']);
});
