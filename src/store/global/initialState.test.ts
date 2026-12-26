import { afterEach, describe, expect, it } from 'vitest';

import {
  HOME_CUSTOMIZE_DEFAULTS,
  HOME_DEFAULTS_VERSION,
  isHomeMinimalLayout,
  resolveHomePreset,
} from '@/features/Home/CustomizeModal/config';

import { createInitialSystemStatus, INITIAL_STATUS } from './initialState';
import { systemStatusSelectors } from './selectors';

const STORAGE_KEY = 'LOBE_SYSTEM_STATUS';

const seed = (value: unknown) => localStorage.setItem(STORAGE_KEY, JSON.stringify(value));

afterEach(() => {
  localStorage.removeItem(STORAGE_KEY);
});

describe('createInitialSystemStatus', () => {
  it('uses the saved sidebar recents count on first paint, defaulting to ten', () => {
    expect(createInitialSystemStatus().recentPageSize).toBe(10);
    seed({ recentPageSize: 5 });
    expect(createInitialSystemStatus().recentPageSize).toBe(5);
  });

  it('restores the shell-defining preferences synchronously', () => {
    seed({ leftPanelWidth: 360, showHomeRail: false, showLeftPanel: false });

    const status = createInitialSystemStatus();

    expect(status.leftPanelWidth).toBe(360);
    expect(status.showHomeRail).toBe(false);
    expect(status.showLeftPanel).toBe(false);
  });

  it('restores the Home customizations that decide layout on first paint', () => {
    seed({ hiddenHomeWidgets: ['news', 'suggestions'], showHomePortrait: false });

    const status = createInitialSystemStatus();

    expect(status.showHomePortrait).toBe(false);
    expect(status.hiddenHomeWidgets).toEqual(['news', 'suggestions']);
  });

  it('restores the agent working panel layout that the chat skeleton reserves', () => {
    seed({ showRightPanel: true, showWorkingOverview: false, workingSidebarWidth: 480 });

    const status = createInitialSystemStatus();

    expect(status.showRightPanel).toBe(true);
    expect(status.showWorkingOverview).toBe(false);
    expect(status.workingSidebarWidth).toBe(480);
  });

  /** @example A cold reload seeded the unfiltered topic page before the async status restore. */
  it('restores the per-agent only-mine topic filter before the route loader reads it', () => {
    seed({ topicOnlyMineByAgent: { agt_a: true, agt_b: false } });

    expect(createInitialSystemStatus().topicOnlyMineByAgent).toEqual({ agt_a: true, agt_b: false });
  });

  it('restores the per-scope empty-rail answer that decides the first Home layout', () => {
    seed({ homeRailEmptyByScope: { 'user_1:personal': true, 'user_1:ws_a': 'yes' } });

    expect(createInitialSystemStatus().homeRailEmptyByScope).toEqual({ 'user_1:personal': true });
  });

  it('drops a malformed persisted only-mine filter', () => {
    seed({ topicOnlyMineByAgent: { agt_a: 'yes', agt_b: true } });
    expect(createInitialSystemStatus().topicOnlyMineByAgent).toEqual({ agt_b: true });

    seed({ topicOnlyMineByAgent: ['agt_a'] });
    expect(createInitialSystemStatus().topicOnlyMineByAgent).toBeUndefined();
  });

  it('opens Home in one column for a browser without a stored rail choice', () => {
    expect(createInitialSystemStatus().showHomeRail).toBe(false);
  });

  it('keeps the rail open for browsers that already stored it', () => {
    seed({ showHomeRail: true });

    expect(createInitialSystemStatus().showHomeRail).toBe(true);
  });

  it('falls back to defaults when nothing is persisted', () => {
    const status = createInitialSystemStatus();

    expect(status.leftPanelWidth).toBe(INITIAL_STATUS.leftPanelWidth);
    expect(status.showHomeRail).toBe(INITIAL_STATUS.showHomeRail);
    expect(status.showLeftPanel).toBe(INITIAL_STATUS.showLeftPanel);
    expect(status.showHomePortrait).toBe(INITIAL_STATUS.showHomePortrait);
    expect(status.hiddenHomeWidgets).toEqual(INITIAL_STATUS.hiddenHomeWidgets);
  });

  it('opens a browser with no stored status on the Minimal preset', () => {
    const status = createInitialSystemStatus();
    const visibility = {
      hiddenWidgets: status.hiddenHomeWidgets!,
      showPortrait: status.showHomePortrait!,
    };

    expect(resolveHomePreset(visibility)).toBe('minimal');
    expect(resolveHomePreset(visibility, true)).toBe('minimal');
    // The portrait and its promo bubble are marketing slots, so the default
    // keeps them inside the centered block.
    expect(status.showHomePortrait).toBe(true);
    expect(isHomeMinimalLayout(visibility.hiddenWidgets, true)).toBe(true);
    expect(status.homeRecentsCount).toBe(5);
  });

  const presetOf = (status: ReturnType<typeof createInitialSystemStatus>) =>
    resolveHomePreset({
      hiddenWidgets: status.hiddenHomeWidgets!,
      showPortrait: status.showHomePortrait!,
    });

  describe('Minimal defaults migration', () => {
    it('moves a stored status that still equals the old Full default to Minimal', () => {
      seed({
        hiddenHomeWidgets: [],
        homeRecentsCount: 8,
        leftPanelWidth: 300,
        showHomePortrait: true,
      });

      const status = createInitialSystemStatus();

      expect(presetOf(status)).toBe('minimal');
      expect(status.homeRecentsCount).toBe(5);
      expect(status.homeDefaultsVersion).toBe(HOME_DEFAULTS_VERSION);
      // Only the Home fields move.
      expect(status.leftPanelWidth).toBe(300);
    });

    it('moves a stored status that predates the Home fields to Minimal', () => {
      seed({ leftPanelWidth: 300, showLeftPanel: true });

      const status = createInitialSystemStatus();

      expect(presetOf(status)).toBe('minimal');
      expect(status.homeRecentsCount).toBe(5);
    });

    it('turns the portrait back on for an untouched portrait-less Minimal', () => {
      seed({
        hiddenHomeWidgets: [...HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets],
        homeDefaultsVersion: 1,
        homeRecentsCount: 5,
        showHomePortrait: false,
      });

      const status = createInitialSystemStatus();

      expect(status.showHomePortrait).toBe(true);
      expect(presetOf(status)).toBe('minimal');
      expect(status.homeDefaultsVersion).toBe(HOME_DEFAULTS_VERSION);
    });

    it('keeps the portrait off when it was switched off in the customize panel', () => {
      seed({
        hiddenHomeWidgets: [...HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets],
        homeCustomized: true,
        homeDefaultsVersion: 1,
        homeRecentsCount: 5,
        showHomePortrait: false,
      });

      const status = createInitialSystemStatus();

      expect(status.showHomePortrait).toBe(false);
    });

    it('runs once: a Full stored after the migration stays Full', () => {
      seed({
        hiddenHomeWidgets: [],
        homeDefaultsVersion: HOME_DEFAULTS_VERSION,
        homeRecentsCount: 8,
        showHomePortrait: true,
      });

      const status = createInitialSystemStatus();

      expect(presetOf(status)).toBe('full');
      expect(status.homeRecentsCount).toBe(8);
    });

    it('keeps a Full chosen in the customize panel', () => {
      seed({
        hiddenHomeWidgets: [],
        homeCustomized: true,
        homeRecentsCount: 8,
        showHomePortrait: true,
      });

      const status = createInitialSystemStatus();

      expect(presetOf(status)).toBe('full');
      expect(status.homeRecentsCount).toBe(8);
    });

    it.each([
      [
        'a hidden widget',
        { hiddenHomeWidgets: ['news'], homeRecentsCount: 8, showHomePortrait: true },
      ],
      ['the portrait off', { hiddenHomeWidgets: [], homeRecentsCount: 8, showHomePortrait: false }],
      [
        'another list count',
        { hiddenHomeWidgets: [], homeRecentsCount: 10, showHomePortrait: true },
      ],
    ])('keeps a stored status changed from the old default (%s)', (_, stored) => {
      seed(stored);

      const status = createInitialSystemStatus();

      expect(status.hiddenHomeWidgets).toEqual(stored.hiddenHomeWidgets);
      expect(status.homeRecentsCount).toBe(stored.homeRecentsCount);
      expect(status.showHomePortrait).toBe(stored.showHomePortrait);
    });
  });

  it('falls back to the Minimal preset when the Home fields are missing from status', () => {
    const state = { status: {} } as Parameters<typeof systemStatusSelectors.showHomePortrait>[0];
    const visibility = {
      hiddenWidgets: systemStatusSelectors.hiddenHomeWidgets(state),
      showPortrait: systemStatusSelectors.showHomePortrait(state),
    };

    expect(resolveHomePreset(visibility, true)).toBe('minimal');
    expect(systemStatusSelectors.homeRecentsCount(state)).toBe(5);
  });

  it('ignores persisted values of the wrong type', () => {
    seed({
      hiddenHomeWidgets: 'news',
      leftPanelWidth: '360',
      showHomePortrait: 'false',
      showLeftPanel: 'false',
    });

    const status = createInitialSystemStatus();

    expect(status.leftPanelWidth).toBe(INITIAL_STATUS.leftPanelWidth);
    expect(status.showLeftPanel).toBe(INITIAL_STATUS.showLeftPanel);
    // Unusable Home fields read as the old Full default they rendered as, so
    // the page moves to Minimal like any other untouched one.
    expect(status.showHomePortrait).toBe(HOME_CUSTOMIZE_DEFAULTS.showHomePortrait);
    expect(status.hiddenHomeWidgets).toEqual(HOME_CUSTOMIZE_DEFAULTS.hiddenHomeWidgets);
  });

  it('survives a corrupted payload', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');

    expect(createInitialSystemStatus().leftPanelWidth).toBe(INITIAL_STATUS.leftPanelWidth);
  });
});
