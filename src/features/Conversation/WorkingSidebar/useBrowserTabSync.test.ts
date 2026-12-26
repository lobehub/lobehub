import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeBrowserTab,
  handleOpenTabRequest,
  useBrowserTabSyncStore,
} from '@/services/electron/browserTabs';

import { useBrowserTabSync } from './useBrowserTabSync';

const { listPages, navigate, release } = vi.hoisted(() => ({
  listPages: vi.fn(),
  navigate: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@/services/electron/browserSidebar', () => ({
  electronBrowserSidebarService: { listPages, navigate },
}));
vi.mock('@/services/electron/browserWebviewRegistry', () => ({
  browserWebviewRegistry: { ensure: async () => undefined, release },
}));

const BASE = 'topic:tpc_1';

const renderSync = (enabled = true) => {
  let tabs = ['files', 'browser'];
  const updateOpenedTabs = (updater: (current: string[]) => string[]) => {
    tabs = updater(tabs);
  };
  const hook = renderHook(
    ({ on }) => useBrowserTabSync({ baseSessionId: BASE, enabled: on, updateOpenedTabs }),
    { initialProps: { on: enabled } },
  );
  return { getTabs: () => tabs, hook };
};

describe('useBrowserTabSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBrowserTabSyncStore.setState({ pending: {} });
    listPages.mockResolvedValue([{ sessionId: BASE }]);
    navigate.mockResolvedValue({ success: true });
  });

  it('adds a tab a page opened in this conversation to the sidebar', async () => {
    const { getTabs } = renderSync();

    await act(async () => {
      await handleOpenTabRequest(
        { openerSessionId: BASE, url: 'https://b.example' },
        { getActiveBaseSessionId: () => BASE },
      );
    });

    expect(getTabs()).toEqual(['files', 'browser', expect.stringMatching(/^browser:\w{8}$/)]);
  });

  it('keeps a background conversation’s tabs until its sidebar is shown', async () => {
    await handleOpenTabRequest(
      { openerSessionId: BASE, url: 'https://b.example' },
      { getActiveBaseSessionId: () => 'topic:other' },
    );
    const { getTabs, hook } = renderSync(false);
    expect(getTabs()).toEqual(['files', 'browser']);

    hook.rerender({ on: true });

    expect(getTabs()).toHaveLength(3);
    expect(useBrowserTabSyncStore.getState().pending[BASE]).toBeUndefined();
  });

  it('removes a tab the agent closed', async () => {
    const { getTabs } = renderSync();
    await act(async () => {
      await handleOpenTabRequest(
        { openerSessionId: BASE, url: 'https://b.example' },
        { getActiveBaseSessionId: () => BASE },
      );
    });
    const tab = getTabs()[2];

    act(() => closeBrowserTab(BASE, tab.slice('browser:'.length)));

    expect(getTabs()).toEqual(['files', 'browser']);
    expect(release).toHaveBeenCalledWith(`${BASE}:tab:${tab.slice('browser:'.length)}`);
  });

  it('loads the link in the page itself outside a conversation', async () => {
    await handleOpenTabRequest(
      { openerSessionId: 'draft-agent:a', url: 'https://b.example' },
      { getActiveBaseSessionId: () => undefined },
    );

    expect(navigate).toHaveBeenCalledWith({ sessionId: 'draft-agent:a', url: 'https://b.example' });
    expect(useBrowserTabSyncStore.getState().pending).toEqual({});
  });
});
