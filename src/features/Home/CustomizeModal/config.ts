// The sections HomeInbox owns. Kept apart from the full key list because the
// main column's standalone block (recents) is rendered by HomeModeContent
// rather than HomeInbox.
export const HOME_INBOX_WIDGET_KEYS = [
  'goals',
  'needsYou',
  'unread',
  'running',
  'news',
  'usage',
  'suggestions',
] as const;

export const HOME_WIDGET_KEYS = [...HOME_INBOX_WIDGET_KEYS, 'recents'] as const;

export type HomeInboxWidgetKey = (typeof HOME_INBOX_WIDGET_KEYS)[number];
export type HomeWidgetKey = (typeof HOME_WIDGET_KEYS)[number];

/**
 * A flat list of nine switches makes the reader hold the whole page in their
 * head to find one section. The grouping that lets you find one without
 * reading them all is **where the section sits on Home** — you already know
 * which part of the page you want less of, so the panel is read by pointing at
 * it rather than by recalling a category name.
 *
 * That makes membership a fact about the page, not a taste call: the main
 * column carries the agent feeds, and the rail carries
 * goals, news and suggestions (`RAIL_INBOX_PROPS` hides needs-you, running and
 * unread from the rail; `ownsRailSections` decides the rest). A widget that
 * moves columns must move groups with it.
 *
 * The order inside each group follows the page top-down, so scanning the panel
 * and scanning Home walk the same path.
 */
export const HOME_WIDGET_GROUPS = [
  { key: 'agent', widgets: ['unread', 'needsYou', 'running', 'recents'] },
  { key: 'rail', widgets: ['goals', 'news', 'usage', 'suggestions'] },
] as const satisfies ReadonlyArray<{ key: string; widgets: readonly HomeWidgetKey[] }>;

export type HomeWidgetGroupKey = (typeof HOME_WIDGET_GROUPS)[number]['key'];

export const HOME_COUNT_MIN = 3;
export const HOME_COUNT_MAX = 15;

export const HOME_PRESET_KEYS = ['minimal', 'balanced', 'full'] as const;

export type HomePresetKey = (typeof HOME_PRESET_KEYS)[number];

interface HomePreset {
  // Applied along with the preset, but left out of `resolveHomePreset`'s
  // comparison: how much a list shows is a separate axis from which sections
  // exist, and re-tuning it must not drop the page out of its preset.
  count: number;
  hiddenWidgets: readonly HomeWidgetKey[];
  showPortrait: boolean;
}

export const HOME_PRESETS: Record<HomePresetKey, HomePreset> = {
  balanced: {
    count: 5,
    hiddenWidgets: ['unread', 'running', 'news', 'suggestions'],
    showPortrait: false,
  },
  full: { count: 8, hiddenWidgets: [], showPortrait: true },
  // The portrait stays on: it and its promo bubble are Home's marketing slots,
  // alongside the new-model row under the composer. It renders inside the
  // centered greeting + composer block, so it does not change the layout.
  minimal: { count: 5, hiddenWidgets: HOME_WIDGET_KEYS, showPortrait: true },
};

// A page nobody customized starts as Minimal: no dashboard sections, but the
// portrait with its promo bubble and the new-model row stay. Derived from the
// preset so the two cannot drift apart. Stored statuses reach it through
// `migrateHomeCustomization`.
const HOME_DEFAULT_PRESET = HOME_PRESETS.minimal;

export const HOME_CUSTOMIZE_DEFAULTS = {
  hiddenHomeWidgets: [...HOME_DEFAULT_PRESET.hiddenWidgets] as string[],
  homeRecentsCount: HOME_DEFAULT_PRESET.count,
  showHomePortrait: HOME_DEFAULT_PRESET.showPortrait,
};

/**
 * The Home defaults each version shipped with, indexed by `homeDefaultsVersion`
 * (a status without one was written under version 0). An untouched page is
 * recognized by still equaling the defaults of the version it was stored under,
 * so a page put back on the defaults with Reset follows every later change too.
 *
 * Entries are literal snapshots, never derived from the presets or the current
 * defaults: a later edit to either must not rewrite what an old version stored.
 * To change the defaults, append the new values here.
 */
const HOME_DEFAULTS_HISTORY: readonly (typeof HOME_CUSTOMIZE_DEFAULTS)[] = [
  // 0: Full, before Minimal became the default.
  { hiddenHomeWidgets: [], homeRecentsCount: 8, showHomePortrait: true },
  // 1: Minimal without the portrait.
  {
    hiddenHomeWidgets: [
      'goals',
      'needsYou',
      'unread',
      'running',
      'news',
      'usage',
      'suggestions',
      'recents',
    ],
    homeRecentsCount: 5,
    showHomePortrait: false,
  },
  // 2: Minimal with the portrait, so its promo bubble and the new-model row show.
  {
    hiddenHomeWidgets: [
      'goals',
      'needsYou',
      'unread',
      'running',
      'news',
      'usage',
      'suggestions',
      'recents',
    ],
    homeRecentsCount: 5,
    showHomePortrait: true,
  },
];

// What a browser showed before Minimal became the default. A stored status
// written before the Home fields existed has been rendering these values.
export const HOME_LEGACY_CUSTOMIZE_DEFAULTS = HOME_DEFAULTS_HISTORY[0];

export const HOME_DEFAULTS_VERSION = HOME_DEFAULTS_HISTORY.length - 1;

interface StoredHomeCustomization {
  hiddenHomeWidgets?: unknown;
  homeCustomized?: unknown;
  homeDefaultsVersion?: unknown;
  homeRecentsCount?: unknown;
  showHomePortrait?: unknown;
}

const storedDefaultsVersion = (stored: StoredHomeCustomization): number => {
  const version = stored.homeDefaultsVersion;
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0;
};

/**
 * Whether a stored status still shows exactly the defaults of the version it
 * was stored under. `updateSystemStatus` persists the whole status on any UI
 * change, so most browsers stored the defaults without ever opening the
 * customize panel; a missing or malformed field is read as the default it
 * rendered as.
 */
export const isUntouchedHomeDefault = (stored: StoredHomeCustomization): boolean => {
  const baseline = HOME_DEFAULTS_HISTORY[storedDefaultsVersion(stored)];
  if (!baseline) return false;

  const hidden: unknown[] = Array.isArray(stored.hiddenHomeWidgets)
    ? stored.hiddenHomeWidgets
    : baseline.hiddenHomeWidgets;
  const showPortrait =
    typeof stored.showHomePortrait === 'boolean'
      ? stored.showHomePortrait
      : baseline.showHomePortrait;
  const count =
    typeof stored.homeRecentsCount === 'number'
      ? stored.homeRecentsCount
      : baseline.homeRecentsCount;

  return (
    hidden.length === baseline.hiddenHomeWidgets.length &&
    baseline.hiddenHomeWidgets.every((key) => hidden.includes(key)) &&
    showPortrait === baseline.showHomePortrait &&
    count === baseline.homeRecentsCount
  );
};

/**
 * Moves untouched Home pages onto the current defaults once per defaults
 * version (version 1: Full → Minimal; version 2: portrait back on Minimal).
 *
 * The stored data cannot tell "never configured, just persisted the default"
 * apart from "picked the same values", so a status that still equals the
 * defaults it was stored under is treated as unconfigured. Accepted cost: the
 * few who picked Full before `homeCustomized` existed land on Minimal once.
 * Statuses with `homeCustomized` are never touched, and `homeDefaultsVersion`
 * keeps each move from running twice — a Full chosen afterwards stays Full.
 */
export const migrateHomeCustomization = <T extends StoredHomeCustomization>(stored: T): T => {
  // Nothing stored: the page opens on the current defaults without any move.
  if (!stored || typeof stored !== 'object' || Object.keys(stored).length === 0) return stored;
  if (stored.homeCustomized === true) return stored;
  if (storedDefaultsVersion(stored) >= HOME_DEFAULTS_VERSION) return stored;

  if (!isUntouchedHomeDefault(stored))
    return { ...stored, homeDefaultsVersion: HOME_DEFAULTS_VERSION };

  return {
    ...stored,
    hiddenHomeWidgets: [...HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets],
    homeDefaultsVersion: HOME_DEFAULTS_VERSION,
    homeRecentsCount: HOME_CUSTOMIZE_DEFAULTS.homeRecentsCount,
    showHomePortrait: HOME_CUSTOMIZE_DEFAULTS.showHomePortrait,
  };
};

interface HomeVisibilityState {
  hiddenWidgets: string[];
  showPortrait: boolean;
}

/**
 * `usage` is a business-slot widget (`useHomeUsageWidgetActive`): deployments
 * without it must not count the key anywhere — not in the customize panel, not
 * in preset/minimal math, not in "can the rail host anything". Otherwise a key
 * the viewer can neither see nor toggle breaks their stored minimal/full
 * preset the day it ships.
 */
export const effectiveHomeWidgetKeys = (usageActive: boolean): readonly HomeWidgetKey[] =>
  usageActive ? HOME_WIDGET_KEYS : HOME_WIDGET_KEYS.filter((key) => key !== 'usage');

/**
 * Stored lists can carry keys of sections Home no longer has (the task blocks
 * left with Task mode); only the current keys are ever asked about, so those
 * leftovers are inert rather than counted.
 */
export const isHomeWidgetHidden = (key: HomeWidgetKey, hiddenWidgets: string[]): boolean =>
  hiddenWidgets.includes(key);

const hiddenKeySet = ({ hiddenWidgets }: HomeVisibilityState, usageActive: boolean): Set<string> =>
  new Set(
    effectiveHomeWidgetKeys(usageActive).filter((key) => isHomeWidgetHidden(key, hiddenWidgets)),
  );

export const resolveHomePreset = (
  state: HomeVisibilityState,
  usageActive = false,
): HomePresetKey | undefined => {
  const hidden = hiddenKeySet(state, usageActive);
  const available = new Set<string>(effectiveHomeWidgetKeys(usageActive));

  return HOME_PRESET_KEYS.find((key) => {
    const preset = HOME_PRESETS[key];
    const presetHidden = preset.hiddenWidgets.filter((widget) => available.has(widget));

    return (
      preset.showPortrait === state.showPortrait &&
      presetHidden.length === hidden.size &&
      presetHidden.every((widget) => hidden.has(widget))
    );
  });
};

// Nothing is left to stack under the composer, so the page stops being a
// dashboard: the greeting, the portrait when it is on, and the composer become
// one vertically centered block. The portrait sits in that block's header row,
// so it does not decide the layout. Derived from the switches rather than
// stored, so it can never disagree with them.
export const isHomeMinimalLayout = (hiddenWidgets: string[], usageActive = false): boolean =>
  effectiveHomeWidgetKeys(usageActive).every((key) => isHomeWidgetHidden(key, hiddenWidgets));

// An error banner covers every widget whose content it reports on, not just the
// one it is named after: the topic feed powers unread AND running, and the briefs
// fetch powers needsYou AND news. Narrowing either pair back to one key lets a
// hidden widget silence a failure that explains the other's absence.
const HOME_SECTION_WIDGET_COVERAGE: Record<string, HomeWidgetKey[]> = {
  'goals': ['goals'],
  'goals-error': ['goals'],
  'needsYou': ['needsYou'],
  'needsYou-error': ['needsYou', 'news'],
  'needsYou-loading': ['needsYou'],
  'news': ['news'],
  'running': ['running'],
  'topics-error': ['unread', 'running'],
  'unread': ['unread'],
};

export const isWidgetSectionVisible = (sectionKey: string, hidden: string[]): boolean => {
  const covered = HOME_SECTION_WIDGET_COVERAGE[sectionKey];
  return !covered || covered.some((widget) => !hidden.includes(widget));
};
