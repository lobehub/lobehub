import type {
  SkillAgentAccess,
  SkillSyncEntry,
  SkillSyncSnapshot,
} from '@lobechat/electron-client-ipc';
import {
  LOCAL_SKILL_AGENTS,
  type LocalSkillAgentId,
} from '@lobechat/heterogeneous-agents/localSkillAgents';
import type { SkillListItem } from '@lobechat/types';

import {
  librarySkillView,
  localSkillView,
  type SkillSyncNote,
  type SkillSyncView,
} from '../SkillSync/skillSyncView';

export type SkillCardStatus =
  | 'cloudChanges'
  | 'cloudOnly'
  | 'localChanges'
  | 'localOnly'
  | 'synced'
  | Exclude<SkillSyncNote['key'], 'cloudChanges' | 'linkedFrom' | 'localChanges'>;

/** One skill of the library page: in the library, on this computer, or both. */
export interface SkillCardData {
  /** Agents on this computer; empty without skill sync. */
  agents: SkillAgentAccess[];
  /** My own assistants that have it on. */
  assistantIds: string[];
  description?: string;
  entry?: SkillSyncEntry;
  /** The library skill; absent while it exists only on this computer. */
  item?: SkillListItem;
  /** What the address calls it. */
  key: string;
  name: string;
  /** Unknown where this computer does not take part. */
  status?: SkillCardStatus;
  title: string;
  view: SkillSyncView;
}

export type AssistantModes = Record<string, readonly string[]>;

const statusOf = (entry: SkillSyncEntry, { note }: SkillSyncView): SkillCardStatus => {
  // With auto sync on there is no note, but the two sides still differ until it ran.
  if (note && !['cloudChanges', 'linkedFrom', 'localChanges'].includes(note.key))
    return note.key as SkillCardStatus;
  switch (entry.state) {
    case 'cloud-changes': {
      return 'cloudChanges';
    }
    case 'local-changes': {
      return 'localChanges';
    }
    case 'cloud-only':
    case 'missing-locally': {
      return 'cloudOnly';
    }
    case 'local-only': {
      return 'localOnly';
    }
    default: {
      return 'synced';
    }
  }
};

/** Folders of a library skill have its id; the others are told apart by name, then folder. */
const localKey = ({ dir, duplicates, name, shadows }: SkillSyncEntry) =>
  shadows ? `folder:${dir ?? duplicates?.[0]}` : `local:${name}`;

const byTitle = (a: SkillCardData, b: SkillCardData) =>
  Number(!!b.view.warning) - Number(!!a.view.warning) || a.title.localeCompare(b.title);

/** Every skill once, with the ones that wait for a decision first. */
export const buildSkillCards = (
  library: SkillListItem[],
  snapshot: SkillSyncSnapshot | undefined,
  modes: AssistantModes = {},
): SkillCardData[] => {
  const linked = new Map<string, SkillSyncEntry>();
  const local: SkillSyncEntry[] = [];
  for (const entry of snapshot?.entries ?? []) {
    if (entry.id && !entry.shadows) linked.set(entry.id, entry);
    else local.push(entry);
  }
  const off = (snapshot?.agents ?? []).map((id) => ({ id, on: false }));

  const cards: SkillCardData[] = library.map((item) => {
    const entry = linked.get(item.id);
    const problem = snapshot?.problems.find(({ name }) => name === entry?.name);
    const view = librarySkillView(entry, { autoSync: !!snapshot?.autoSync, problem });
    return {
      agents: entry?.agents ?? off,
      assistantIds: Object.keys(modes).filter((id) => modes[id].includes(item.identifier)),
      description: item.description ?? entry?.description,
      entry,
      item,
      key: item.id,
      name: item.name,
      status: entry && statusOf(entry, view),
      title: item.title || entry?.title || item.name,
      view,
    };
  });
  for (const entry of local) {
    const view = localSkillView(entry);
    cards.push({
      agents: entry.agents ?? off,
      assistantIds: [],
      description: entry.description,
      entry,
      key: localKey(entry),
      name: entry.name,
      status: statusOf(entry, view),
      title: entry.title || entry.name,
      view,
    });
  }
  return cards.sort(byTitle);
};

/** The skill an address names. One that was only here changes its key once it is uploaded. */
export const findSkillCard = (
  cards: SkillCardData[],
  key: string | null,
): SkillCardData | undefined =>
  key
    ? (cards.find((card) => card.key === key) ??
      cards.find((card) => card.item && `local:${card.name}` === key))
    : undefined;

export const SKILL_FILTERS = ['all', 'decide', 'changes', 'local', 'cloud'] as const;
export type SkillFilter = (typeof SKILL_FILTERS)[number];

const FILTERS: Record<SkillFilter, (card: SkillCardData) => boolean> = {
  all: () => true,
  changes: ({ status, view }) =>
    !view.warning && (status === 'cloudChanges' || status === 'localChanges'),
  cloud: ({ status, view }) => !view.warning && status === 'cloudOnly',
  decide: ({ view }) => !!view.warning,
  local: ({ item, view }) => !view.warning && !item,
};

export const matchesFilter = (card: SkillCardData, filter: SkillFilter) => FILTERS[filter](card);

export const countFilters = (cards: SkillCardData[]): Record<SkillFilter, number> =>
  Object.fromEntries(
    SKILL_FILTERS.map((filter) => [filter, cards.filter(FILTERS[filter]).length]),
  ) as Record<SkillFilter, number>;

export const matchesSkill = (
  { description, name, title }: Pick<SkillCardData, 'description' | 'name' | 'title'>,
  keyword: string,
): boolean => {
  const query = keyword.trim().toLowerCase();
  return !query || [title, name, description].some((text) => text?.toLowerCase().includes(query));
};

export const hasAgent = ({ agents }: Pick<SkillCardData, 'agents'>, id: string) =>
  agents.some((agent) => agent.id === id && agent.on);

/** Everyone who could have it already does, so there is nothing to add. */
export const isEverywhere = (
  { agents, assistantIds }: SkillCardData,
  assistants: { id: string }[],
): boolean =>
  agents.every(({ on }) => on) && assistants.every(({ id }) => assistantIds.includes(id));

/** The switches of a skill that is not installed yet: what each pick would lead to. */
export const plannedAccess = (
  agents: LocalSkillAgentId[],
  chosen: readonly LocalSkillAgentId[],
): SkillAgentAccess[] =>
  agents.map((id) => {
    const follows = LOCAL_SKILL_AGENTS.find((agent) => agent.id === id)?.follows ?? [];
    const lockedBy = follows.find((other) => chosen.includes(other) && agents.includes(other));
    return lockedBy ? { id, lockedBy, on: true } : { id, on: chosen.includes(id) };
  });

/**
 * The skills this computer has nothing of, also no folder of its own with that name: only
 * for these does "no agent here" take nothing away from anyone.
 */
export const notOnThisComputer = <T extends Pick<SkillListItem, 'id' | 'name'>>(
  skills: T[],
  snapshot: SkillSyncSnapshot | undefined,
): T[] => {
  const present = (snapshot?.entries ?? []).filter(({ state }) => state !== 'cloud-only');
  return skills.filter(
    ({ id, name }) =>
      !present.some(
        (entry) => entry.id === id || entry.name.trim().toLowerCase() === name.trim().toLowerCase(),
      ),
  );
};

/** What several skills have in common: a switch is on when all of them have it. */
export const sharedAccess = (
  cards: SkillCardData[],
): Pick<SkillCardData, 'agents' | 'assistantIds'> => {
  const [first, ...rest] = cards;
  if (!first) return { agents: [], assistantIds: [] };
  return {
    agents: first.agents.map(({ id }) => {
      const each = cards.map(({ agents }) => agents.find((agent) => agent.id === id));
      // Locked for some only: the switch still means something for the others.
      const lockedBy = each.every((agent) => agent?.lockedBy) ? each[0]?.lockedBy : undefined;
      return { id, lockedBy, on: each.every((agent) => agent?.on) };
    }),
    assistantIds: first.assistantIds.filter((id) =>
      rest.every(({ assistantIds }) => assistantIds.includes(id)),
    ),
  };
};

/** What one click can sync of these: nothing that waits for a decision. */
export const syncTargets = (cards: SkillCardData[]): { dirs: string[]; ids: string[] } => {
  const open = cards.filter(({ view }) => !view.warning);
  return {
    dirs: open.flatMap(({ entry, status }) =>
      entry?.dir && (status === 'localChanges' || status === 'localOnly') ? entry.dir : [],
    ),
    ids: open.flatMap(({ entry, status }) =>
      entry?.id && (status === 'cloudChanges' || status === 'cloudOnly') ? entry.id : [],
    ),
  };
};
