import { describe, expect, it } from 'vitest';

import { isTopicSearchToggleActive, resolveTopicSearchToggleAction } from './toggleAction';

describe('TopicSearchToggle action helpers', () => {
  it('opens and stays inactive when the right panel is closed', () => {
    expect(isTopicSearchToggleActive({ paneActive: false, showRightPanel: false })).toBe(false);
    expect(resolveTopicSearchToggleAction({ paneActive: false, showRightPanel: false })).toBe(
      'open',
    );
  });

  it('opens and stays inactive when the right panel shows another tab', () => {
    expect(isTopicSearchToggleActive({ paneActive: false, showRightPanel: true })).toBe(false);
    expect(resolveTopicSearchToggleAction({ paneActive: false, showRightPanel: true })).toBe(
      'open',
    );
  });

  it('stays active and closes when the right panel shows the active search pane', () => {
    expect(isTopicSearchToggleActive({ paneActive: true, showRightPanel: true })).toBe(true);
    expect(resolveTopicSearchToggleAction({ paneActive: true, showRightPanel: true })).toBe(
      'close',
    );
  });

  it('treats a stale active pane flag as inactive while the right panel is closed', () => {
    expect(isTopicSearchToggleActive({ paneActive: true, showRightPanel: false })).toBe(false);
    expect(resolveTopicSearchToggleAction({ paneActive: true, showRightPanel: false })).toBe(
      'open',
    );
  });
});
