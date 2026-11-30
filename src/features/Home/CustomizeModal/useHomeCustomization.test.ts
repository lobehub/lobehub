import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useGlobalStore } from '@/store/global';
import { initialState } from '@/store/global/initialState';

import {
  HOME_CUSTOMIZE_DEFAULTS,
  HOME_DEFAULTS_SNAPSHOT,
  HOME_PRESETS,
  HOME_WIDGET_GROUPS,
  HOME_WIDGET_KEYS,
  isHomeMinimalLayout,
  isHomeWidgetHidden,
  isUntouchedHomeDefault,
  isWidgetSectionVisible,
  resolveHomePreset,
} from './config';
import { clampHomeCount, toggleHiddenWidget, useHomeCustomization } from './useHomeCustomization';

describe('toggleHiddenWidget', () => {
  it('hides a visible widget', () => {
    expect(toggleHiddenWidget([], 'news')).toEqual(['news']);
  });

  it('shows a hidden widget', () => {
    expect(toggleHiddenWidget(['news'], 'news')).toEqual([]);
  });

  it('preserves other hidden widgets', () => {
    const result = toggleHiddenWidget(['news'], 'unread');
    expect(result).toContain('news');
    expect(result).toContain('unread');
  });
});

describe('clampHomeCount', () => {
  it('clamps below the minimum', () => {
    expect(clampHomeCount(2)).toBe(3);
  });

  it('clamps above the maximum', () => {
    expect(clampHomeCount(20)).toBe(15);
  });

  it('keeps an in-range value unchanged', () => {
    expect(clampHomeCount(8)).toBe(8);
  });
});

describe('resolveHomePreset', () => {
  const stateOf = (key: keyof typeof HOME_PRESETS) => ({
    hiddenWidgets: [...HOME_PRESETS[key].hiddenWidgets],
    showPortrait: HOME_PRESETS[key].showPortrait,
  });

  it('names each preset from the switches it spells out', () => {
    expect(resolveHomePreset(stateOf('minimal'))).toBe('minimal');
    expect(resolveHomePreset(stateOf('balanced'))).toBe('balanced');
    expect(resolveHomePreset(stateOf('full'))).toBe('full');
  });

  it('ignores the order the hidden widgets were stored in', () => {
    expect(
      resolveHomePreset({
        hiddenWidgets: ['suggestions', 'news', 'unread', 'running'],
        showPortrait: false,
      }),
    ).toBe('balanced');
  });

  it('ignores keys it does not know, so a stale entry cannot mask a preset', () => {
    expect(resolveHomePreset({ hiddenWidgets: ['retiredWidget'], showPortrait: true })).toBe(
      'full',
    );
  });

  it('names no preset once a single switch departs from one', () => {
    expect(resolveHomePreset({ hiddenWidgets: ['news'], showPortrait: true })).toBeUndefined();
  });

  it('tells the presets apart by the portrait alone', () => {
    expect(resolveHomePreset({ hiddenWidgets: [], showPortrait: false })).toBeUndefined();
  });

  // The usage widget is a business slot: where it doesn't exist, its key must
  // not count, or shipping it would silently break every stored preset.
  describe('usage availability', () => {
    const legacyMinimal = HOME_WIDGET_KEYS.filter((key) => key !== 'usage');

    it('keeps a pre-usage minimal selection minimal where the slot is empty', () => {
      expect(resolveHomePreset({ hiddenWidgets: [...legacyMinimal], showPortrait: false })).toBe(
        'minimal',
      );
    });

    it('keeps an empty hidden set full where the slot is empty', () => {
      expect(resolveHomePreset({ hiddenWidgets: [], showPortrait: true }, false)).toBe('full');
    });

    it('requires the usage switch too once the slot is active', () => {
      expect(
        resolveHomePreset({ hiddenWidgets: [...legacyMinimal], showPortrait: false }, true),
      ).toBeUndefined();
      expect(
        resolveHomePreset({ hiddenWidgets: [...HOME_WIDGET_KEYS], showPortrait: false }, true),
      ).toBe('minimal');
    });

    it('counts a visible usage widget toward full once the slot is active', () => {
      expect(resolveHomePreset({ hiddenWidgets: [], showPortrait: true }, true)).toBe('full');
    });
  });
});

describe('isHomeMinimalLayout', () => {
  it('centers the page once every section and the portrait are off', () => {
    expect(isHomeMinimalLayout({ hiddenWidgets: [...HOME_WIDGET_KEYS], showPortrait: false })).toBe(
      true,
    );
  });

  it('keeps the dashboard while the portrait still has a lane to sit in', () => {
    expect(isHomeMinimalLayout({ hiddenWidgets: [...HOME_WIDGET_KEYS], showPortrait: true })).toBe(
      false,
    );
  });

  it('ignores the usage key where its slot is empty, but demands it where active', () => {
    const legacyAllHidden = HOME_WIDGET_KEYS.filter((key) => key !== 'usage');

    expect(isHomeMinimalLayout({ hiddenWidgets: [...legacyAllHidden], showPortrait: false })).toBe(
      true,
    );
    expect(
      isHomeMinimalLayout({ hiddenWidgets: [...legacyAllHidden], showPortrait: false }, true),
    ).toBe(false);
  });

  it('keeps the dashboard while one section still has something to stack', () => {
    expect(
      isHomeMinimalLayout({
        hiddenWidgets: HOME_WIDGET_KEYS.filter((key) => key !== 'recents'),
        showPortrait: false,
      }),
    ).toBe(false);
  });
});

describe('HOME_WIDGET_GROUPS', () => {
  const grouped = HOME_WIDGET_GROUPS.flatMap((group) => group.widgets);

  it('gives every widget exactly one group, so none can fall out of the panel', () => {
    expect([...grouped].sort()).toEqual([...HOME_WIDGET_KEYS].sort());
  });

  // The groups name where a section sits on Home, so membership is a fact about
  // the page rather than a taste call. Live running work now sits in the main
  // agent flow before recents; goals, news and suggestions occupy the rail.
  // Move a section between columns and this test is the thing that says the
  // panel now lies.
  it.each([
    ['agent', ['unread', 'needsYou', 'running', 'recents']],
    ['rail', ['goals', 'news', 'usage', 'suggestions']],
  ])('groups %s by where those sections render on Home', (key, widgets) => {
    expect(HOME_WIDGET_GROUPS.find((group) => group.key === key)?.widgets).toEqual(widgets);
  });
});

describe('isHomeWidgetHidden', () => {
  // A Minimal page saved while Home still had Task mode lists the task blocks
  // too. Those keys no longer name a section.
  const STORED_WITH_TASK_KEYS = [...HOME_WIDGET_KEYS, 'tasks', 'scheduledTasks'];

  it('reads a section as hidden only when it is listed', () => {
    expect(isHomeWidgetHidden('news', ['news'])).toBe(true);
    expect(isHomeWidgetHidden('news', ['recents'])).toBe(false);
  });

  it('keeps a stored preset after the task blocks left Home', () => {
    expect(resolveHomePreset({ hiddenWidgets: STORED_WITH_TASK_KEYS, showPortrait: false })).toBe(
      'minimal',
    );
    expect(isHomeMinimalLayout({ hiddenWidgets: STORED_WITH_TASK_KEYS, showPortrait: false })).toBe(
      true,
    );
  });
});

describe('isWidgetSectionVisible', () => {
  it('hides a loading section governed by a hidden widget', () => {
    expect(isWidgetSectionVisible('needsYou-loading', ['needsYou'])).toBe(false);
  });

  it('keeps the topic error banner while running still needs it', () => {
    expect(isWidgetSectionVisible('topics-error', ['unread'])).toBe(true);
  });

  it('hides the topic error banner only once unread and running are both hidden', () => {
    expect(isWidgetSectionVisible('topics-error', ['unread', 'running'])).toBe(false);
  });

  it('keeps the briefs error banner while news still needs it', () => {
    expect(isWidgetSectionVisible('needsYou-error', ['needsYou'])).toBe(true);
  });

  it('hides the briefs error banner only once needs-you and news are both hidden', () => {
    expect(isWidgetSectionVisible('needsYou-error', ['needsYou', 'news'])).toBe(false);
  });

  it('keeps an unmapped section visible', () => {
    expect(isWidgetSectionVisible('unknown-section', ['unread'])).toBe(true);
  });
});

// The flag is what keeps a panel choice through later changes of the Home
// defaults (`migrateHomeCustomization`), so every panel write must set it.
describe('useHomeCustomization marks the page as customized', () => {
  beforeEach(() => {
    useGlobalStore.setState({ isStatusInit: true, status: { ...initialState.status } });
  });

  const homeCustomized = () => useGlobalStore.getState().status.homeCustomized;

  it.each([
    [
      'picking the Full preset',
      (h: ReturnType<typeof useHomeCustomization>) => h.applyPreset('full'),
    ],
    ['toggling a widget', (h: ReturnType<typeof useHomeCustomization>) => h.toggleWidget('news')],
    ['toggling the portrait', (h: ReturnType<typeof useHomeCustomization>) => h.togglePortrait()],
    [
      'changing the list count',
      (h: ReturnType<typeof useHomeCustomization>) => h.setRecentsCount(9),
    ],
  ])('on %s', (_, change) => {
    const { result } = renderHook(() => useHomeCustomization());

    act(() => change(result.current));

    expect(homeCustomized()).toBe(true);
  });

  it('clears the mark on Reset, so the page follows the defaults again', () => {
    const { result } = renderHook(() => useHomeCustomization());

    act(() => result.current.applyPreset('full'));
    act(() => result.current.reset());

    expect(homeCustomized()).toBe(false);
    expect(
      resolveHomePreset({
        hiddenWidgets: useGlobalStore.getState().status.hiddenHomeWidgets!,
        showPortrait: useGlobalStore.getState().status.showHomePortrait!,
      }),
    ).toBe('minimal');
  });
});

// Each stored status is compared with the defaults of the version it was
// stored under; otherwise a page Reset under version 1 would read as
// customized the next time the defaults change.
describe('isUntouchedHomeDefault', () => {
  // Changing the defaults without appending a snapshot would leave pages stored
  // under the old defaults unrecognized, so a defaults change must fail here.
  it('has a snapshot for the current defaults', () => {
    expect(HOME_DEFAULTS_SNAPSHOT.homeRecentsCount).toBe(HOME_CUSTOMIZE_DEFAULTS.homeRecentsCount);
    expect(HOME_DEFAULTS_SNAPSHOT.showHomePortrait).toBe(HOME_CUSTOMIZE_DEFAULTS.showHomePortrait);
    expect([...HOME_DEFAULTS_SNAPSHOT.hiddenHomeWidgets].sort()).toEqual(
      [...HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets].sort(),
    );
  });

  it('reads an unversioned status by the old Full defaults', () => {
    expect(
      isUntouchedHomeDefault({
        hiddenHomeWidgets: [],
        homeRecentsCount: 8,
        showHomePortrait: true,
      }),
    ).toBe(true);
  });

  it('reads a version 1 status by the Minimal defaults, in any stored order', () => {
    expect(
      isUntouchedHomeDefault({
        hiddenHomeWidgets: [...HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets].reverse(),
        homeDefaultsVersion: 1,
        homeRecentsCount: HOME_CUSTOMIZE_DEFAULTS.homeRecentsCount,
        showHomePortrait: HOME_CUSTOMIZE_DEFAULTS.showHomePortrait,
      }),
    ).toBe(true);
  });

  it('treats the old Full values stored under version 1 as a choice', () => {
    expect(
      isUntouchedHomeDefault({
        hiddenHomeWidgets: [],
        homeDefaultsVersion: 1,
        homeRecentsCount: 8,
        showHomePortrait: true,
      }),
    ).toBe(false);
  });

  it('treats a version it does not know as a choice', () => {
    expect(isUntouchedHomeDefault({ homeDefaultsVersion: 99 })).toBe(false);
  });
});
