import { describe, expect, it } from 'vitest';

import { SidebarTabKey } from '@/store/global/initialState';

import { getActiveTabKey } from './useActiveTabKey';

describe('getActiveTabKey', () => {
  it.each([
    ['/', SidebarTabKey.Home],
    ['/apps', 'apps'],
    ['/apps/companion', 'apps/companion'],
    ['/tasks', SidebarTabKey.Tasks],
    ['/goals', SidebarTabKey.Goals],
    ['/resource/library', SidebarTabKey.Resource],
    ['/settings/profile', SidebarTabKey.Setting],
  ])('reads the first segment of personal route %s', (pathname, expected) => {
    expect(getActiveTabKey(pathname)).toBe(expected);
  });

  it.each([
    ['/lobehub', SidebarTabKey.Home],
    ['/lobehub/', SidebarTabKey.Home],
    ['/lobehub/apps/companion', 'apps/companion'],
    ['/lobehub/tasks', SidebarTabKey.Tasks],
    ['/lobehub/goals', SidebarTabKey.Goals],
    ['/lobehub/projects', 'projects'],
    ['/lobehub/resource', SidebarTabKey.Resource],
    ['/lobehub/image', SidebarTabKey.Image],
    ['/lobehub/community/agent', SidebarTabKey.Community],
  ])('skips the workspace slug in %s', (pathname, expected) => {
    expect(getActiveTabKey(pathname)).toBe(expected);
  });

  it.each([
    ['/task/T-1', SidebarTabKey.Tasks],
    ['/lobehub/task/T-1', SidebarTabKey.Tasks],
    ['/goal/goal_1', SidebarTabKey.Goals],
    ['/lobehub/project/proj_1/tasks', 'projects'],
    ['/video', SidebarTabKey.Image],
    ['/lobehub/music', SidebarTabKey.Image],
  ])('maps detail and sibling route %s to its sidebar tab', (pathname, expected) => {
    expect(getActiveTabKey(pathname)).toBe(expected);
  });
});
