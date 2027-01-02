import { BUSINESS_SIDEBAR_ITEMS } from '@/business/client/businessSidebarItems';
import { HOME_CUSTOMIZE_DEFAULTS } from '@/features/Home/CustomizeModal/config';
import { type TopicGroupMode } from '@/types/topic';

import type {
  AgentDocumentSort,
  ChannelListSort,
  DocsPageSectionKey,
  DocsPageSectionView,
  GlobalState,
  ModelDetailPanelExpandedKey,
  ProjectListSortBy,
  ProjectListViewMode,
  ProjectTopicSubGroupMode,
  SystemStatus,
  WorkspaceOverridableField,
} from '../initialState';
import {
  DEFAULT_DOCS_PAGE_SECTION_VIEW,
  DEFAULT_HOME_SIDEBAR_EXPANDED_KEYS,
  DEFAULT_SIDEBAR_PROJECT_PAGE_SIZE,
  INITIAL_STATUS,
  MODEL_DETAIL_PANEL_EXPANDABLE_KEYS,
  WORKSPACE_OVERRIDABLE_FIELDS,
} from '../initialState';

/**
 * Read a workspace-overridable field from SystemStatus.
 * When `workspaceId` is non-null and the overlay carries the field, returns the overlay
 * value; otherwise falls back to the top-level (personal mode) value.
 */
export const readOverridableField = <K extends WorkspaceOverridableField>(
  status: SystemStatus,
  field: K,
  workspaceId: string | null,
): SystemStatus[K] => {
  if (workspaceId) {
    const overlay = status.workspace?.[field];
    if (overlay !== undefined) return overlay as SystemStatus[K];
  }
  return status[field];
};

const OVERRIDABLE_SET = new Set<string>(WORKSPACE_OVERRIDABLE_FIELDS);

/**
 * Reshape an `updateSystemStatus` patch when the user is inside a workspace:
 * whitelisted fields land in `workspace.*` so they do not bleed into personal
 * mode. Non-whitelisted fields stay at the top level. An explicit `workspace`
 * key in the patch is preserved and merged with the routed overlay.
 *
 * Pass `workspaceId = null` to bypass routing (init path, personal mode).
 */
export const routeOverlayWrites = (
  patch: Partial<SystemStatus>,
  workspaceId: string | null,
): Partial<SystemStatus> => {
  if (!workspaceId) return patch;

  const { workspace: explicitOverlay, ...rest } = patch;
  const overlayUpdates: Partial<Pick<SystemStatus, WorkspaceOverridableField>> = {};
  const topLevel: Partial<SystemStatus> = {};

  for (const key of Object.keys(rest)) {
    if (OVERRIDABLE_SET.has(key)) {
      (overlayUpdates as any)[key] = (rest as any)[key];
    } else {
      (topLevel as any)[key] = (rest as any)[key];
    }
  }

  const overlay = { ...explicitOverlay, ...overlayUpdates };
  return Object.keys(overlay).length > 0 ? { ...topLevel, workspace: overlay } : topLevel;
};

export const systemStatus = (s: GlobalState) => s.status;

export const NAV_PANEL_MIN_WIDTH = 240;
export const NAV_PANEL_MAX_WIDTH = 400;
/** Dragging the edge narrower than this and releasing collapses the left panel. */
export const NAV_PANEL_COLLAPSE_THRESHOLD = 200;

const normalizeNavPanelWidth = (width: number | string | undefined): number => {
  const parsed = typeof width === 'string' ? Number.parseInt(width) : width;
  const fallback = INITIAL_STATUS.leftPanelWidth;

  if (!parsed || !Number.isFinite(parsed)) return fallback;

  return Math.min(NAV_PANEL_MAX_WIDTH, Math.max(NAV_PANEL_MIN_WIDTH, parsed));
};

const agentBuilderPanelWidth = (s: GlobalState) => s.status.agentBuilderPanelWidth || 360;

const sessionGroupKeys =
  (workspaceId: string | null) =>
  (s: GlobalState): string[] => {
    const value = readOverridableField(s.status, 'expandSessionGroupKeys', workspaceId);
    return value || INITIAL_STATUS.expandSessionGroupKeys;
  };

const collapsedTopicGroupKeys =
  (mode: TopicGroupMode) =>
  (s: GlobalState): string[] | undefined =>
    s.status.collapsedTopicGroupKeysByMode?.[mode];

const docsPageSectionView =
  (section: DocsPageSectionKey) =>
  (s: GlobalState): DocsPageSectionView => {
    const stored = s.status.docsPageSectionViews?.[section];
    return stored
      ? { ...DEFAULT_DOCS_PAGE_SECTION_VIEW, ...stored }
      : DEFAULT_DOCS_PAGE_SECTION_VIEW;
  };

const projectTopicSubGroupMode =
  (groupId: string) =>
  (s: GlobalState): ProjectTopicSubGroupMode =>
    s.status.projectTopicSubGroupModeByGroup?.[groupId] ?? 'none';

const agentSidebarSections =
  (agentId: string | undefined) =>
  (s: GlobalState): Record<string, boolean> | undefined =>
    agentId ? s.status.expandAgentSidebarSectionsByAgent?.[agentId] : undefined;

const projectSidebarSections =
  (projectId: string | undefined) =>
  (s: GlobalState): Record<string, boolean> | undefined =>
    projectId ? s.status.expandProjectSidebarSectionsByProject?.[projectId] : undefined;

const projectOnboardingDismissed =
  (projectId: string | undefined) =>
  (s: GlobalState): boolean =>
    Boolean(projectId && s.status.dismissedProjectOnboarding?.[projectId]);

/** Whether the topic list owned by `ownerId` (agent / group / project) shows only my topics. */
const topicOnlyMine =
  (ownerId: string | undefined) =>
  (s: GlobalState): boolean =>
    !!ownerId && !!s.status.topicOnlyMineByAgent?.[ownerId];

/** Upper bound of `topic.getTopics`'s `pageSize` input on the server. */
export const MAX_TOPIC_PAGE_SIZE = 100;

/**
 * Clamped to the server's cap: the project sidebar's "load more" used to grow
 * the persisted value past 100, after which every topic list request failed
 * validation. Clamping on read recovers users who already persisted it.
 */
const topicPageSize = (s: GlobalState): number =>
  Math.min(s.status.topicPageSize || 20, MAX_TOPIC_PAGE_SIZE);

const agentPageSize = (s: GlobalState): number => s.status.agentPageSize || 5;

const privateAgentPageSize = (s: GlobalState): number => s.status.privateAgentPageSize || 5;

const recentPageSize = (s: GlobalState): number =>
  s.status.recentPageSize || INITIAL_STATUS.recentPageSize;
const sidebarProjectPageSize = (s: GlobalState): number =>
  s.status.sidebarProjectPageSize || DEFAULT_SIDEBAR_PROJECT_PAGE_SIZE;

const pagePageSize = (s: GlobalState): number => s.status.pagePageSize || 20;
const taskListViewOptions = (s: GlobalState) =>
  s.status.taskListViewOptions || {
    groupBy: 'status',
    nestedSubTasks: true,
    orderBy: 'updatedAt',
    orderCompletedByRecency: true,
    orderDirection: 'asc',
    showSubTasks: false,
    subGroupBy: 'none',
  };

const EMPTY_TASK_LIST_FILTERS: NonNullable<GlobalState['status']['taskListFilters']> = [];

const taskListFilters = (s: GlobalState) => s.status.taskListFilters ?? EMPTY_TASK_LIST_FILTERS;

const taskListFilter = (scope: string) => (s: GlobalState) =>
  taskListFilters(s).find((entry) => entry.scope === scope)?.filter;

const EMPTY_TASK_LIST_COLLAPSED_GROUPS: NonNullable<
  GlobalState['status']['taskListCollapsedGroups']
> = [];

const taskListCollapsedGroups = (s: GlobalState) =>
  s.status.taskListCollapsedGroups ?? EMPTY_TASK_LIST_COLLAPSED_GROUPS;

const taskListCollapsedGroupKeys = (scope: string) => (s: GlobalState) =>
  taskListCollapsedGroups(s).find((entry) => entry.scope === scope)?.keys;

const taskListViewMode = (s: GlobalState) => s.status.taskListViewMode ?? 'list';

/** The Scheduled tab opens on its calendar unless the table was picked. */
const scheduledTaskViewMode = (s: GlobalState) => s.status.scheduledTaskView ?? 'list';
// Default the inline composer to collapsed so a populated task list keeps the
// records at the top of the fold; the empty-state hero still shows the full
// composer, and the header "+" expands it inline on demand.
const taskCreateInlineCollapsed = (s: GlobalState): boolean =>
  s.status.taskCreateInlineCollapsed ?? true;

export const DEFAULT_KANBAN_HIDDEN_COLUMNS: string[] = ['done', 'canceled'];

const taskKanbanHiddenColumns = (s: GlobalState): string[] =>
  s.status.taskKanbanHiddenColumns ?? DEFAULT_KANBAN_HIDDEN_COLUMNS;

const taskKanbanHiddenPanelCollapsed = (s: GlobalState): boolean =>
  s.status.taskKanbanHiddenPanelCollapsed ?? false;

export const CHANNELS_SECTION_KEY = 'channels';

/**
 * Stored alongside the hidden sections once Channels have been hidden by default. Without it a
 * list saved before that default could not tell "the user showed Channels" from "the list predates
 * the default", so a list lacking it gets Channels hidden once; showing Channels later only drops
 * `channels` and keeps this marker. It names no section, so nothing renders for it.
 */
export const CHANNELS_HIDDEN_BY_DEFAULT = 'channels:hidden-by-default';

export const GENERATION_SECTION_KEY = 'image';

/**
 * Marker for Generation's move into the sidebar "More" menu, which lists the hidden nav links.
 * Works like `CHANNELS_HIDDEN_BY_DEFAULT`: a list without it gets Generation moved once, and
 * pinning Generation back to the sidebar later only drops `image` and keeps this marker.
 */
export const GENERATION_IN_MORE_BY_DEFAULT = 'image:in-more-by-default';

export const SKILLS_SECTION_KEY = 'skills';
/**
 * Memory's sidebar link. Not `memory`: that id marks layouts saved before Memory moved into
 * Settings, and `dropFormerDefaultBottom` keys its one-time migration on it.
 */
export const MEMORY_SECTION_KEY = 'memories';

/**
 * Marker for Skills starting in "More"; same rule as `GENERATION_IN_MORE_BY_DEFAULT`. Lists saved
 * while Skills was a first-level link by default lack it, so they get Skills moved once.
 */
export const SKILLS_IN_MORE_BY_DEFAULT = 'skills:in-more-by-default';
/** Marker of the former default that showed Skills in the sidebar; dropped from stored lists. */
const FORMER_SKILLS_IN_SIDEBAR_BY_DEFAULT = 'skills:in-sidebar-by-default';

/** Marker for Memory starting in "More"; same rule as `GENERATION_IN_MORE_BY_DEFAULT`. */
export const MEMORY_IN_MORE_BY_DEFAULT = 'memories:in-more-by-default';

const LEADING_BUSINESS_SIDEBAR_IDS = BUSINESS_SIDEBAR_ITEMS.filter(
  (item) => item.defaultPlacement === 'start',
).map((item) => item.id);
const TRAILING_BUSINESS_SIDEBAR_IDS = BUSINESS_SIDEBAR_ITEMS.filter(
  (item) => item.defaultPlacement !== 'start',
).map((item) => item.id);
const LEADING_BUSINESS_SIDEBAR_SET = new Set(LEADING_BUSINESS_SIDEBAR_IDS);
const BUSINESS_HIDDEN_BY_DEFAULT_ITEMS = BUSINESS_SIDEBAR_ITEMS.filter(
  (item) => item.hiddenByDefault,
);

/**
 * Channels start hidden; the user turns them on from the sidebar customizer. Generation,
 * Skills and Memory start in the "More" menu.
 */
export const DEFAULT_HIDDEN_SECTIONS: string[] = [
  CHANNELS_SECTION_KEY,
  CHANNELS_HIDDEN_BY_DEFAULT,
  GENERATION_SECTION_KEY,
  GENERATION_IN_MORE_BY_DEFAULT,
  SKILLS_SECTION_KEY,
  SKILLS_IN_MORE_BY_DEFAULT,
  MEMORY_SECTION_KEY,
  MEMORY_IN_MORE_BY_DEFAULT,
  ...BUSINESS_HIDDEN_BY_DEFAULT_ITEMS.flatMap((item) => [item.id, `${item.id}:in-more-by-default`]),
];

const applyHiddenByDefault = (hidden: string[], key: string, marker: string): string[] =>
  hidden.includes(marker) ? hidden : [...hidden.filter((item) => item !== key), key, marker];

/** Hide Channels in a stored list that predates their hidden-by-default rule. */
export const applyChannelsHiddenByDefault = (hidden: string[]): string[] =>
  applyHiddenByDefault(hidden, CHANNELS_SECTION_KEY, CHANNELS_HIDDEN_BY_DEFAULT);

/** Move Generation into "More" in a stored list that predates that default. */
export const applyGenerationInMoreByDefault = (hidden: string[]): string[] =>
  applyHiddenByDefault(hidden, GENERATION_SECTION_KEY, GENERATION_IN_MORE_BY_DEFAULT);

/** Put Skills in "More" in a stored list that predates that default. */
export const applySkillsInMoreByDefault = (hidden: string[]): string[] =>
  hidden.includes(SKILLS_IN_MORE_BY_DEFAULT)
    ? hidden
    : applyHiddenByDefault(
        hidden.filter((item) => item !== FORMER_SKILLS_IN_SIDEBAR_BY_DEFAULT),
        SKILLS_SECTION_KEY,
        SKILLS_IN_MORE_BY_DEFAULT,
      );

/** Put Memory in "More" in a stored list that predates that default. */
export const applyMemoryInMoreByDefault = (hidden: string[]): string[] =>
  applyHiddenByDefault(hidden, MEMORY_SECTION_KEY, MEMORY_IN_MORE_BY_DEFAULT);

const applyBusinessHiddenDefaults = (hidden: string[]): string[] =>
  BUSINESS_HIDDEN_BY_DEFAULT_ITEMS.reduce(
    (acc, item) => applyHiddenByDefault(acc, item.id, `${item.id}:in-more-by-default`),
    hidden,
  );

const applySectionDefaults = (hidden: string[]): string[] =>
  applyBusinessHiddenDefaults(
    applyMemoryInMoreByDefault(
      applySkillsInMoreByDefault(
        applyGenerationInMoreByDefault(
          applyChannelsHiddenByDefault(normalizeLegacyHiddenSections(hidden)),
        ),
      ),
    ),
  );

/** Sections hidden by default in workspace mode until the user customizes
 * sidebar visibility. `recents` lives in personal mode where the catch-all
 * stream is useful, but in a workspace the agent/project lists are the
 * primary entry points — surfacing recents on top adds noise. */
export const WORKSPACE_DEFAULT_HIDDEN_SECTIONS: string[] = ['recents'];

/** Sections hidden by default for the given mode. The customize-sidebar
 * "Reset to default" path uses this so resetting in a workspace restores
 * the workspace defaults, not the empty personal-mode defaults. */
export const getDefaultHiddenSections = (isWorkspaceMode: boolean): string[] =>
  isWorkspaceMode
    ? [...DEFAULT_HIDDEN_SECTIONS, ...WORKSPACE_DEFAULT_HIDDEN_SECTIONS]
    : [...DEFAULT_HIDDEN_SECTIONS];

/** Tasks and Goals share one sidebar entry, so one control hides both. */
export const setSidebarSectionHidden = (hidden: string[], key: string, hide: boolean): string[] => {
  const keys = key === 'tasks' ? ['tasks', 'goals'] : [key];
  const remaining = hidden.filter((item) => !keys.includes(item));
  return hide ? [...remaining, ...keys] : remaining;
};

// Keep the combined entry reachable if either destination was visible before the merge.
const keepCombinedTasksEntry = (hidden: string[]): string[] =>
  hidden.includes('tasks') && !hidden.includes('goals')
    ? hidden.filter((key) => key !== 'tasks')
    : hidden;

const hiddenSidebarSections =
  (workspaceId: string | null) =>
  (s: GlobalState): string[] => {
    if (workspaceId) {
      const overlay = s.status.workspace?.hiddenSidebarSections;
      // Once the user touches sidebar visibility in this workspace the overlay
      // owns the list — including an explicit empty array meaning "show all".
      if (overlay !== undefined) return keepCombinedTasksEntry(applySectionDefaults(overlay));
      // Untouched workspace: inherit any personal-mode hides and layer the
      // workspace defaults on top so `recents` starts collapsed.
      const personal = s.status.hiddenSidebarSections ?? DEFAULT_HIDDEN_SECTIONS;
      const merged = [...applySectionDefaults(personal)];
      for (const k of WORKSPACE_DEFAULT_HIDDEN_SECTIONS) {
        if (!merged.includes(k)) merged.push(k);
      }
      return keepCombinedTasksEntry(merged);
    }
    return keepCombinedTasksEntry(
      applySectionDefaults(s.status.hiddenSidebarSections ?? DEFAULT_HIDDEN_SECTIONS),
    );
  };

const sidebarExpandedKeys =
  (workspaceId: string | null) =>
  (s: GlobalState): string[] =>
    normalizeLegacyExpandedKeys(
      readOverridableField(s.status, 'sidebarExpandedKeys', workspaceId) ??
        DEFAULT_HOME_SIDEBAR_EXPANDED_KEYS,
    );

/** Sentinel id representing the flex spacer slot. Its position in `sidebarItems`
 * determines where the sidebar pushes items to the bottom. */
export const SIDEBAR_SPACER_ID = '__spacer__';

/**
 * Renders nothing. A saved order carrying it was written after Recents moved to
 * the bottom of the sections, so it is never re-sorted by
 * `moveRecentsLastFromFormerDefault` again — a later choice to put Recents back
 * up stays put.
 */
export const SIDEBAR_RECENTS_LAST_MARKER = '__recents_last__';

export const DEFAULT_SIDEBAR_ITEMS: string[] = [
  ...LEADING_BUSINESS_SIDEBAR_IDS,
  'tasks',
  'goals',
  'resource',
  'image',
  SKILLS_SECTION_KEY,
  MEMORY_SECTION_KEY,
  'community',
  ...TRAILING_BUSINESS_SIDEBAR_IDS,
  'favorites',
  'project',
  'agent',
  'channels',
  'recents',
  SIDEBAR_SPACER_ID,
  SIDEBAR_RECENTS_LAST_MARKER,
];

/** Sentinels kept in the saved order that never render as a row. */
export const SIDEBAR_SENTINEL_IDS = new Set([SIDEBAR_SPACER_ID, SIDEBAR_RECENTS_LAST_MARKER]);

/** Items that must stay contiguous in the sidebar list (accordion block). */
export const SIDEBAR_ACCORDION_KEYS = new Set([
  'favorites',
  'project',
  'agent',
  'channels',
  'recents',
]);

/**
 * Section key of the former workspace "Private" accordion. It was merged into
 * the single "Agents" (`agent`) section; saved layouts may still carry it.
 */
export const LEGACY_PRIVATE_SECTION_KEY = 'private';
const AGENT_SECTION_KEY = 'agent';
const PROJECT_SECTION_KEY = 'project';
const RECENTS_SECTION_KEY = 'recents';

/**
 * Map a saved section order onto the merged Agents section: `private` is
 * dropped, and when the order has no `agent` yet, `agent` takes the slot
 * `private` held. Returns the input reference when nothing changes.
 */
export const normalizeLegacyAgentItems = (items: string[]): string[] => {
  const privateIndex = items.indexOf(LEGACY_PRIVATE_SECTION_KEY);
  if (privateIndex === -1) return items;

  if (items.includes(AGENT_SECTION_KEY)) {
    return items.filter((key) => key !== LEGACY_PRIVATE_SECTION_KEY);
  }
  const next = [...items];
  next[privateIndex] = AGENT_SECTION_KEY;
  return next.filter((key) => key !== LEGACY_PRIVATE_SECTION_KEY);
};

/**
 * Hidden sections: `private` no longer exists and the Agents section is always
 * shown, so the key is simply dropped.
 */
export const normalizeLegacyHiddenSections = (hidden: string[]): string[] =>
  hidden.includes(LEGACY_PRIVATE_SECTION_KEY)
    ? hidden.filter((key) => key !== LEGACY_PRIVATE_SECTION_KEY)
    : hidden;

/**
 * Expanded sections: the merged Agents section stays expanded when either of
 * the two former sections was.
 */
export const normalizeLegacyExpandedKeys = (keys: string[]): string[] => {
  if (!keys.includes(LEGACY_PRIVATE_SECTION_KEY)) return keys;

  const withoutPrivate = keys.filter((key) => key !== LEGACY_PRIVATE_SECTION_KEY);
  return withoutPrivate.includes(AGENT_SECTION_KEY)
    ? withoutPrivate
    : [...withoutPrivate, AGENT_SECTION_KEY];
};

/** Links that used to sit below the spacer by default. */
const FORMER_BOTTOM_LINKS = new Set(['image', 'community']);
/** Memory left the sidebar for Settings; only layouts saved before that still list it. */
const RETIRED_MEMORY_KEY = 'memory';
/** Everything earlier defaults kept below the spacer, besides Memory. `pages` is retired. */
const FORMER_DEFAULT_BOTTOM_KEYS = new Set(['community', 'image', 'pages', 'resource']);

const arraysEqual = (a: string[], b: string[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

// Invariant: spacer always sits immediately after the recents+agent block. Any
// stored position is ignored — the spacer is re-anchored on every read so legacy
// states (e.g. from the move-up/down dropdown that used to leave the spacer
// floating above the accordion) self-heal.
const normalizeSpacerPosition = (order: string[]): string[] => {
  const withoutSpacer = order.filter((k) => k !== SIDEBAR_SPACER_ID);

  let insertAt = -1;
  for (let i = withoutSpacer.length - 1; i >= 0; i--) {
    if (SIDEBAR_ACCORDION_KEYS.has(withoutSpacer[i])) {
      insertAt = i + 1;
      break;
    }
  }
  if (insertAt === -1) {
    const bottomIdx = withoutSpacer.findIndex((k) => FORMER_BOTTOM_LINKS.has(k));
    insertAt = bottomIdx === -1 ? withoutSpacer.length : bottomIdx;
  }

  return [...withoutSpacer.slice(0, insertAt), SIDEBAR_SPACER_ID, ...withoutSpacer.slice(insertAt)];
};

// Generation, Plugins and Docs moved above the accordion. A layout saved before
// that still lists `memory`, which no saved layout contains afterwards, so the
// move runs once per layout and never undoes a later choice to keep them below.
// A bottom group holding anything else was arranged by hand and stays. The links
// are only dropped here: the backfill puts them back in their default order.
const dropFormerDefaultBottom = (order: string[]): string[] => {
  if (!order.includes(RETIRED_MEMORY_KEY)) return order;

  const without = order.filter((k) => k !== RETIRED_MEMORY_KEY);
  const spacerIndex = without.indexOf(SIDEBAR_SPACER_ID);
  const bottom = without.slice(spacerIndex + 1);
  return bottom.length > 0 && bottom.every((k) => FORMER_DEFAULT_BOTTOM_KEYS.has(k))
    ? without.slice(0, spacerIndex + 1)
    : without;
};

// Projects are a collapsible section again, laid out like Agents. Saved orders
// (and the backfill) can hold `project` among the links above the block, where
// a section would split the block in two, so move it into the block right above
// Agents; a saved order without it gets it there too. A spot the user picked
// inside the block is kept.
const placeProjectInAccordion = (order: string[]): string[] => {
  const projectIndex = order.indexOf(PROJECT_SECTION_KEY);
  const isSection = (k: string) => k !== PROJECT_SECTION_KEY && SIDEBAR_ACCORDION_KEYS.has(k);
  const blockStart = order.findIndex(isSection);
  if (blockStart === -1) return order;

  if (projectIndex !== -1) {
    const blockEnd = order.findLastIndex(isSection);
    // Inside the block, or right above or below it, the block stays whole.
    if (projectIndex >= blockStart - 1 && projectIndex <= blockEnd + 1) return order;
  }

  const without = order.filter((k) => k !== PROJECT_SECTION_KEY);
  const agentIndex = without.indexOf(AGENT_SECTION_KEY);
  const insertAt = agentIndex === -1 ? without.findIndex(isSection) : agentIndex;
  return [...without.slice(0, insertAt), PROJECT_SECTION_KEY, ...without.slice(insertAt)];
};

// Backfill missing default keys just before the accordion, keeping the accordion
// flush with the spacer.
// Channels used to render right below Agents outside the saved order; a saved
// order without them keeps them in that spot instead of the top of the block.
const withChannelsAfterAgent = (order: string[]): string[] => {
  if (order.includes(CHANNELS_SECTION_KEY)) return order;
  const agentIndex = order.indexOf(AGENT_SECTION_KEY);
  if (agentIndex === -1) return order;
  return [...order.slice(0, agentIndex + 1), CHANNELS_SECTION_KEY, ...order.slice(agentIndex + 1)];
};

// Section orders earlier defaults saved (Projects and Channels already placed
// by the steps above). Recents now sits below every other section.
const FORMER_DEFAULT_SECTION_ORDERS = [
  ['favorites', 'recents', 'project', 'agent', 'channels'],
  ['favorites', 'project', 'agent', 'recents', 'channels'],
];

// A saved order whose sections still follow an earlier default takes Recents to
// the bottom of the block. An order arranged any other way was chosen by hand and
// stays. The marker is appended either way, so this runs once per layout: the
// next save carries the marker and a later move of Recents is never undone.
const moveRecentsLastFromFormerDefault = (order: string[]): string[] => {
  if (order.includes(SIDEBAR_RECENTS_LAST_MARKER)) return order;

  const sections = order.filter((k) => SIDEBAR_ACCORDION_KEYS.has(k));
  const isFormerDefault = FORMER_DEFAULT_SECTION_ORDERS.some((former) =>
    arraysEqual(former, sections),
  );
  if (!isFormerDefault) return [...order, SIDEBAR_RECENTS_LAST_MARKER];

  const without = order.filter((k) => k !== RECENTS_SECTION_KEY);
  const lastSection = without.findLastIndex((k) => SIDEBAR_ACCORDION_KEYS.has(k));
  return [
    ...without.slice(0, lastSection + 1),
    RECENTS_SECTION_KEY,
    ...without.slice(lastSection + 1),
    SIDEBAR_RECENTS_LAST_MARKER,
  ];
};

const backfillKnownKeys = (order: string[]): string[] => {
  const nextOrder = withChannelsAfterAgent(placeProjectInAccordion(order));
  const withSpacer = dropFormerDefaultBottom(normalizeSpacerPosition(nextOrder));
  const present = new Set(withSpacer);
  const missing = DEFAULT_SIDEBAR_ITEMS.filter(
    (k) => !SIDEBAR_SENTINEL_IDS.has(k) && !present.has(k),
  );

  if (missing.length === 0) return withSpacer;

  const spacerIdx = withSpacer.indexOf(SIDEBAR_SPACER_ID);
  let accordionStartIdx = spacerIdx;
  for (let i = 0; i < spacerIdx; i++) {
    if (SIDEBAR_ACCORDION_KEYS.has(withSpacer[i])) {
      accordionStartIdx = i;
      break;
    }
  }

  const missingLeading = missing.filter((k) => LEADING_BUSINESS_SIDEBAR_SET.has(k));
  const missingTrailing = missing.filter((k) => !LEADING_BUSINESS_SIDEBAR_SET.has(k));

  return [
    ...missingLeading,
    ...withSpacer.slice(0, accordionStartIdx),
    ...missingTrailing,
    ...withSpacer.slice(accordionStartIdx),
  ];
};

const withAllKnownKeys = (order: string[]): string[] =>
  moveRecentsLastFromFormerDefault(backfillKnownKeys(order));

const accordionIndices = (items: string[]): number[] => {
  const out: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (SIDEBAR_ACCORDION_KEYS.has(items[i])) out.push(i);
  }
  return out;
};

const reorderInner = (items: string[], from: number, to: number): string[] => {
  const key = items[from];
  const accIdx = accordionIndices(items);

  // Moving an accordion item across the block's outer boundary → move whole block together.
  if (SIDEBAR_ACCORDION_KEYS.has(key) && accIdx.length >= 2) {
    const first = accIdx[0];
    const last = accIdx.at(-1)!;
    const crossesBoundary = (from === first && to < first) || (from === last && to > last);
    if (crossesBoundary) {
      const block = items.slice(first, last + 1);
      const without = [...items.slice(0, first), ...items.slice(last + 1)];
      // After removing the block, adjust target index for upward/downward movement
      const targetIdx = to < first ? to : to - (last - first + 1) + 1;
      const clamped = Math.max(0, Math.min(without.length, targetIdx));
      return [...without.slice(0, clamped), ...block, ...without.slice(clamped)];
    }
  }

  // Standard reorder
  const moved = [...items];
  const [removed] = moved.splice(from, 1);
  moved.splice(to, 0, removed);

  // Non-accordion item that landed between accordion items → snap to the side matching drag direction.
  if (!SIDEBAR_ACCORDION_KEYS.has(key)) {
    const nextAcc = accordionIndices(moved);
    if (nextAcc.length >= 2) {
      const first = nextAcc[0];
      const last = nextAcc.at(-1)!;
      const contiguous = last - first === nextAcc.length - 1;
      if (!contiguous) {
        const pos = moved.indexOf(key);
        if (pos > first && pos < last) {
          const cleaned = [...moved];
          cleaned.splice(pos, 1);
          const cAcc = accordionIndices(cleaned);
          const insertAt = from < to ? cAcc.at(-1)! + 1 : cAcc[0];
          cleaned.splice(insertAt, 0, key);
          return cleaned;
        }
      }
    }
  }

  return moved;
};

/**
 * Reorder sidebar items while keeping the accordion block (recents + agent) contiguous
 * and the spacer immediately after the accordion block. Returns the original `items`
 * reference when the move resolves to a no-op (e.g. dragging the accordion past the
 * spacer, which the invariant snaps right back), so callers can short-circuit on
 * reference equality.
 */
export const reorderSidebarItems = (items: string[], from: number, to: number): string[] => {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) {
    return items;
  }
  const normalized = normalizeSpacerPosition(reorderInner(items, from, to));
  return arraysEqual(normalized, items) ? items : normalized;
};

const sidebarItems =
  (workspaceId: string | null) =>
  (s: GlobalState): string[] => {
    const items = readOverridableField(s.status, 'sidebarItems', workspaceId);
    if (items && items.length > 0) return withAllKnownKeys(normalizeLegacyAgentItems(items));

    // Migrate from the legacy `sidebarSectionOrder` (canary) which only stored the
    // accordion order (e.g. ['agent', 'recents']). Apply that order to the accordion
    // slot inside the default list so users keep their custom accordion arrangement.
    const legacy =
      s.status.sidebarSectionOrder && normalizeLegacyAgentItems(s.status.sidebarSectionOrder);
    if (legacy && legacy.length > 0) {
      const legacyAcc = legacy.filter((k) => SIDEBAR_ACCORDION_KEYS.has(k));
      if (legacyAcc.length > 0) {
        const seen = new Set<string>();
        const merged: string[] = [];
        for (const k of DEFAULT_SIDEBAR_ITEMS) {
          if (SIDEBAR_ACCORDION_KEYS.has(k)) {
            for (const lk of legacyAcc) {
              if (!seen.has(lk)) {
                merged.push(lk);
                seen.add(lk);
              }
            }
          } else if (!seen.has(k)) {
            merged.push(k);
            seen.add(k);
          }
        }
        return withAllKnownKeys(merged);
      }
    }

    return DEFAULT_SIDEBAR_ITEMS;
  };
const showSystemRole = (s: GlobalState) => s.status.showSystemRole;
const mobileShowTopic = (s: GlobalState) => s.status.mobileShowTopic;
const mobileShowPortal = (s: GlobalState) => s.status.mobileShowPortal;
const showAgentBuilderPanel = (s: GlobalState) => s.status.showAgentBuilderPanel;
const showHomeRail = (s: GlobalState) => s.status.showHomeRail ?? false;
const showHomePortrait = (s: GlobalState) =>
  s.status.showHomePortrait ?? HOME_CUSTOMIZE_DEFAULTS.showHomePortrait;
const hiddenHomeWidgets = (s: GlobalState): string[] =>
  s.status.hiddenHomeWidgets ?? HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets;
const homeGoalsCollapsed = (s: GlobalState): boolean => s.status.homeGoalsCollapsed ?? false;
const teamBoardAttentionCollapsed = (s: GlobalState): boolean =>
  s.status.teamBoardAttentionCollapsed ?? false;
const homeRecentsCount = (s: GlobalState): number =>
  s.status.homeRecentsCount ?? HOME_CUSTOMIZE_DEFAULTS.homeRecentsCount;
const showRightPanel = (s: GlobalState) => s.status.showRightPanel;
const showWorkingOverview = (s: GlobalState) =>
  s.status.showWorkingOverview ?? !s.status.showRightPanel;
const showLeftPanel = (s: GlobalState) => s.navPanelOverride ?? s.status.showLeftPanel;
/**
 * True while a side portal holds the left nav panel in temporary override mode
 * (either folded or reopened as an overlay), so the panel stays in float mode
 * across both open and close animations without squeezing the conversation.
 */
const isNavPanelFloating = (s: GlobalState) => s.navPanelOverride !== undefined;
/**
 * True when the left nav panel was auto-folded beside an open side portal and
 * the user manually reopened it — in that state it floats as an overlay instead
 * of squeezing the conversation column.
 */
const isNavPanelOverlay = (s: GlobalState) => s.navPanelOverride === true;
const showPageAgentPanel = (s: GlobalState) => s.status.showPageAgentPanel;
const showTaskAgentPanel = (s: GlobalState) => s.status.showTaskAgentPanel;
const showTerminalPanel = (s: GlobalState) => s.status.showTerminalPanel;
const showDeviceGatewayIndicator = (s: GlobalState) => s.status.showDeviceGatewayIndicator ?? false;
const terminalPanelHeight = (s: GlobalState) => s.status.terminalPanelHeight || 320;
const showFilePanel = (s: GlobalState) => s.status.showFilePanel;
const showVerifyReportPanel = (s: GlobalState) => s.status.showVerifyReportPanel ?? true;
const showImagePanel = (s: GlobalState) => s.status.showImagePanel;
const showImageTopicPanel = (s: GlobalState) => s.status.showImageTopicPanel;
const hidePWAInstaller = (s: GlobalState) => s.status.hidePWAInstaller;
const isShowCredit = (s: GlobalState) => s.status.isShowCredit;
const language = (s: GlobalState) => s.status.language || 'auto';
const modelDetailPanelExpandedKeys = (s: GlobalState): ModelDetailPanelExpandedKey[] => {
  const collapsedKeys = s.status.modelDetailPanelCollapsedKeys ?? [];

  return MODEL_DETAIL_PANEL_EXPANDABLE_KEYS.filter((key) => !collapsedKeys.includes(key));
};
const modelSwitchPanelTab = (s: GlobalState) => s.status.modelSwitchPanelTab;
const modelSwitchPanelWidth = (s: GlobalState) => s.status.modelSwitchPanelWidth || 460;
const pageAgentPanelWidth = (s: GlobalState) => s.status.pageAgentPanelWidth || 360;
const workingSidebarWidth = (s: GlobalState) => s.status.workingSidebarWidth || 360;

const leftPanelWidth = (s: GlobalState): number => {
  return normalizeNavPanelWidth(s.status.leftPanelWidth);
};
const portalWidth = (s: GlobalState) => s.status.portalWidth || 400;
const portalWidths = (s: GlobalState) => s.status.portalWidths;
const filePanelWidth = (s: GlobalState) => s.status.filePanelWidth;
const groupAgentBuilderPanelWidth = (s: GlobalState) => s.status.groupAgentBuilderPanelWidth || 360;
const imagePanelWidth = (s: GlobalState) => s.status.imagePanelWidth;
const agentListViewMode = (s: GlobalState) => s.status.agentListViewMode || 'card';
const DEFAULT_AGENT_DOCUMENT_SORT: AgentDocumentSort = {
  by: 'name',
  foldersFirst: true,
  order: 'asc',
};
// The server lists Channels newest first; keep that as the default view.
const DEFAULT_CHANNEL_LIST_SORT: ChannelListSort = { by: 'createdAt', order: 'desc' };
const channelListSort = (s: GlobalState): ChannelListSort =>
  s.status.channelListSort ?? DEFAULT_CHANNEL_LIST_SORT;
const projectListSortBy = (s: GlobalState): ProjectListSortBy =>
  s.status.projectListSortBy ?? 'manual';
const projectListViewMode = (s: GlobalState): ProjectListViewMode =>
  s.status.projectListViewMode ?? 'list';
const agentDocumentSort = (s: GlobalState): AgentDocumentSort =>
  s.status.agentDocumentSort ?? DEFAULT_AGENT_DOCUMENT_SORT;
const agentListViewOptions = (s: GlobalState) => s.status.agentListViewOptions;
const agentListExpandedGroupKeys = (s: GlobalState) => s.status.agentListExpandedGroupKeys ?? [];
const agentListRecommendedSectionCollapsed = (s: GlobalState) =>
  s.status.agentListRecommendedSectionCollapsed ?? false;
const agentListSidebarSectionCollapsed = (s: GlobalState) =>
  !s.status.agentListSidebarSectionExpanded;
const imageTopicViewMode = (s: GlobalState) => s.status.imageTopicViewMode || 'grid';
const imageTopicPanelWidth = (s: GlobalState) => s.status.imageTopicPanelWidth;
const musicTopicViewMode = (s: GlobalState) => s.status.musicTopicViewMode || 'list';
const verifyReportPanelWidth = (s: GlobalState) => s.status.verifyReportPanelWidth || 300;
const videoPanelWidth = (s: GlobalState) => s.status.videoPanelWidth;
const videoTopicViewMode = (s: GlobalState) => s.status.videoTopicViewMode || 'grid';
const videoTopicPanelWidth = (s: GlobalState) => s.status.videoTopicPanelWidth;
const showVideoPanel = (s: GlobalState) => s.status.showVideoPanel;
const showVideoTopicPanel = (s: GlobalState) => s.status.showVideoTopicPanel;
const wideScreen = (s: GlobalState) => !s.status.noWideScreen;
const chatInputHeight = (s: GlobalState) => s.status.chatInputHeight || 64;
const expandInputActionbar = (s: GlobalState) => s.status.expandInputActionbar;
const isStatusInit = (s: GlobalState) => !!s.isStatusInit;

const getAgentSystemRoleExpanded =
  (agentId: string) =>
  (s: GlobalState): boolean => {
    const map = s.status.systemRoleExpandedMap || {};
    return map[agentId] === true; // System role is collapsed by default
  };

const disabledModelProvidersSortType = (s: GlobalState) =>
  s.status.disabledModelProvidersSortType || 'default';
const disabledModelsSortType = (s: GlobalState) => s.status.disabledModelsSortType || 'default';

const isNotificationRead =
  (slug: string) =>
  (s: GlobalState): boolean => {
    const slugs = s.status.readNotificationSlugs || [];
    return slugs.includes(slug);
  };

const isBannerDismissed =
  (bannerId: string) =>
  (s: GlobalState): boolean => {
    const ids = s.status.dismissedBannerIds || [];
    return ids.includes(bannerId);
  };
const tokenDisplayFormatShort = (s: GlobalState) =>
  s.status.tokenDisplayFormatShort !== undefined ? s.status.tokenDisplayFormatShort : true;

/** Whether the home rail last settled empty in `scope` (a cache scope). */
const homeRailEmpty =
  (scope: string) =>
  (s: GlobalState): boolean =>
    s.status.homeRailEmptyByScope?.[scope] ?? false;

/** The home AgentSelect choice made in `scope` (a cache scope), if any. */
const homeSelectedAgentId =
  (scope: string) =>
  (s: GlobalState): string | undefined =>
    s.status.homeSelectedAgentIdByScope?.[scope];

export const systemStatusSelectors = {
  agentBuilderPanelWidth,
  agentDocumentSort,
  channelListSort,
  projectListSortBy,
  projectListViewMode,
  agentListExpandedGroupKeys,
  agentListRecommendedSectionCollapsed,
  agentListSidebarSectionCollapsed,
  agentListViewMode,
  agentListViewOptions,
  agentPageSize,
  chatInputHeight,
  disabledModelProvidersSortType,
  disabledModelsSortType,
  expandInputActionbar,
  docsPageSectionView,
  filePanelWidth,
  getAgentSystemRoleExpanded,
  groupAgentBuilderPanelWidth,
  hiddenHomeWidgets,
  hiddenSidebarSections,
  hidePWAInstaller,
  homeGoalsCollapsed,
  homeRailEmpty,
  homeRecentsCount,
  homeSelectedAgentId,
  imagePanelWidth,
  imageTopicViewMode,
  imageTopicPanelWidth,
  isBannerDismissed,
  isNotificationRead,
  isShowCredit,
  isStatusInit,
  language,
  leftPanelWidth,
  mobileShowPortal,
  mobileShowTopic,
  modelDetailPanelExpandedKeys,
  modelSwitchPanelTab,
  modelSwitchPanelWidth,
  pageAgentPanelWidth,
  pagePageSize,
  portalWidth,
  portalWidths,
  privateAgentPageSize,
  recentPageSize,
  taskCreateInlineCollapsed,
  taskKanbanHiddenColumns,
  taskKanbanHiddenPanelCollapsed,
  taskListCollapsedGroupKeys,
  taskListCollapsedGroups,
  scheduledTaskViewMode,
  taskListViewMode,
  taskListFilter,
  taskListFilters,
  taskListViewOptions,
  teamBoardAttentionCollapsed,
  sidebarExpandedKeys,
  sidebarProjectPageSize,
  agentSidebarSections,
  projectOnboardingDismissed,
  projectSidebarSections,
  sidebarItems,
  sessionGroupKeys,
  showAgentBuilderPanel,
  showDeviceGatewayIndicator,
  showFilePanel,
  showHomePortrait,
  showHomeRail,
  showImagePanel,
  showImageTopicPanel,
  isNavPanelFloating,
  isNavPanelOverlay,
  showLeftPanel,
  showPageAgentPanel,
  showRightPanel,
  showSystemRole,
  showTaskAgentPanel,
  showWorkingOverview,
  showTerminalPanel,
  showVerifyReportPanel,
  showVideoPanel,
  showVideoTopicPanel,
  systemStatus,
  terminalPanelHeight,
  verifyReportPanelWidth,
  tokenDisplayFormatShort,
  collapsedTopicGroupKeys,
  projectTopicSubGroupMode,
  topicOnlyMine,
  topicPageSize,
  videoPanelWidth,
  musicTopicViewMode,
  videoTopicViewMode,
  videoTopicPanelWidth,
  wideScreen,
  workingSidebarWidth,
};
