import { describe, expect, it } from 'vitest';

import { resolveNavPanelKey } from './routeKey';

describe('resolveNavPanelKey', () => {
  it.each([
    ['/', null, 'home'],
    ['/lobe-team', 'lobe-team', 'home'],
    ['/tasks', null, 'home'],
    ['/lobe-team/task/task-1', 'lobe-team', 'home'],
    ['/agent/agent-1', null, 'agent'],
    ['/lobe-team/agent/agent-1', 'lobe-team', 'agent'],
    ['/agent/agent-1/docs', null, 'agent-docs'],
    ['/agent/agent-1/docs/docs-1', null, 'agent-docs'],
    ['/lobe-team/agent/agent-1/docs/docs-1', 'lobe-team', 'agent-docs'],
    // An own skill's page shares the docs sidebar; the profile Skills tab does not.
    ['/agent/agent-1/skills/skl-1', null, 'agent-docs'],
    ['/lobe-team/agent/agent-1/skills/skl-1', 'lobe-team', 'agent-docs'],
    ['/agent/agent-1/skills', null, 'agent'],
    ['/group/group-1', null, 'group'],
    ['/settings/profile', null, 'settings'],
    ['/lobe-team/settings/general', 'lobe-team', 'workspace-settings'],
    ['/lobe-team/community', 'lobe-team', 'discover'],
    // The Marketplace (formerly Community) and its migrated skill/connector pages.
    ['/marketplace', null, 'discover'],
    ['/marketplace/skill/installed', null, 'discover'],
    ['/lobe-team/marketplace/connector', 'lobe-team', 'discover'],
    ['/lobe-team/resource', 'lobe-team', 'resource'],
    // The library gallery keeps the Docs sidebar; one library has its own.
    ['/lobe-team/resource/library', 'lobe-team', 'resource'],
    ['/lobe-team/resource/library/kb-1', 'lobe-team', 'resourceLibrary'],
    ['/resource/library/kb-1/folder', null, 'resourceLibrary'],
    ['/lobe-team/memory', 'lobe-team', 'memory'],
    ['/lobe-team/eval', 'lobe-team', 'eval'],
    ['/lobe-team/eval/bench/benchmark-1', 'lobe-team', 'evalBench'],
    ['/lobe-team/page/page-1', 'lobe-team', 'page'],
    ['/project/project-1', null, 'project'],
    ['/lobe-team/project/project-1/library/kb-1', 'lobe-team', 'project'],
    ['/lobe-team/image', 'lobe-team', 'image'],
    ['/lobe-team/video', 'lobe-team', 'video'],
    // An agent-owned skill's page lists every skill beside it, not the home sidebar.
    ['/skills/skill-1', null, 'skills'],
    ['/lobe-team/skills/skill-1', 'lobe-team', 'skills'],
    // An artboard's own page is full screen; the bare path only redirects.
    ['/artboards/art-1', null, 'fullscreen'],
    ['/lobe-team/artboards/art-1', 'lobe-team', 'fullscreen'],
    ['/artboards', null, 'home'],
    // So is an opened file; pages keep the Docs sidebar, library files their tree.
    ['/resource/file/file_1', null, 'fullscreen'],
    ['/lobe-team/resource/file/file_1', 'lobe-team', 'fullscreen'],
    ['/resource/page/abc', null, 'resource'],
    ['/resource/library/kb-1/file/file_1', null, 'resourceLibrary'],
  ])('maps %s to %s', (pathname, activeWorkspaceSlug, expected) => {
    expect(resolveNavPanelKey(pathname, activeWorkspaceSlug)).toBe(expected);
  });

  it('gives a file opened from the drive the whole window, and the list its sidebar', () => {
    expect(resolveNavPanelKey('/resource/drive', null, '?file=file_1')).toBe('fullscreen');
    expect(resolveNavPanelKey('/resource/drive/images', null, '?sorter=name')).toBe('resource');
  });
});
