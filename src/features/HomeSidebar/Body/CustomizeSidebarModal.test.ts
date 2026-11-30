import { describe, expect, it } from 'vitest';

import { getAvailableSidebarItems, getSortableSidebarItemIds } from './CustomizeSidebarModal';

describe('CustomizeSidebarModal', () => {
  it('allows Projects to be reordered and hidden', () => {
    expect(getAvailableSidebarItems(false).some((item) => item.id === 'project')).toBe(true);
    expect(getSortableSidebarItemIds(false).has('project')).toBe(true);
  });

  it('no longer offers Dashboards as a sidebar item', () => {
    expect(getSortableSidebarItemIds(false).has('dashboard')).toBe(false);
    expect(getSortableSidebarItemIds(true).has('dashboard')).toBe(false);
  });

  it.each([false, true])('offers one combined Tasks entry (workspace: %s)', (workspace) => {
    expect(getSortableSidebarItemIds(workspace).has('goals')).toBe(false);
    expect(getAvailableSidebarItems(workspace).find((item) => item.id === 'tasks')).toMatchObject({
      labelKey: 'tab.goalsAndTasks',
      labelNs: 'chat',
    });
  });

  it('offers Channels, hideable, only while the Channels sidebar is enabled', () => {
    expect(getSortableSidebarItemIds(false).has('channels')).toBe(false);
    expect(getSortableSidebarItemIds(false, { channelsEnabled: true }).has('channels')).toBe(true);
    expect(getSortableSidebarItemIds(true, { channelsEnabled: true }).has('channels')).toBe(true);

    const channels = getAvailableSidebarItems(true, { channelsEnabled: true }).find(
      (item) => item.id === 'channels',
    );
    expect(channels).toMatchObject({ labelKey: 'title', labelNs: 'channel' });
    expect(channels?.alwaysVisible).toBeUndefined();
  });
});
