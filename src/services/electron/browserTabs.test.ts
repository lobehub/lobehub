import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handleOpenTabRequest, openBrowserTab, useBrowserTabSyncStore } from './browserTabs';

const { listPages, navigate } = vi.hoisted(() => ({ listPages: vi.fn(), navigate: vi.fn() }));

vi.mock('./browserSidebar', () => ({ electronBrowserSidebarService: { listPages, navigate } }));
vi.mock('./browserWebviewRegistry', () => ({
  browserWebviewRegistry: { ensure: async () => undefined, release: vi.fn() },
}));

const BASE = 'topic:tpc_1';

describe('browser tab limit', () => {
  /** Loads that have not finished: their guests are not registered in main yet. */
  let pendingLoads: (() => void)[];

  beforeEach(() => {
    vi.clearAllMocks();
    useBrowserTabSyncStore.setState({ pending: {} });
    pendingLoads = [];
    // Main only knows the main page until a new guest registers.
    listPages.mockResolvedValue([{ sessionId: BASE }]);
    navigate.mockImplementation(
      ({ sessionId }) =>
        new Promise((resolve) => {
          if (sessionId === BASE) resolve({ success: true });
          else pendingLoads.push(() => resolve({ success: true }));
        }),
    );
  });

  it('holds a popup burst to the limit while the new guests are still registering', async () => {
    await Promise.all(
      Array.from({ length: 8 }, () =>
        handleOpenTabRequest(
          { openerSessionId: BASE, url: 'https://b.example' },
          { getActiveBaseSessionId: () => BASE },
        ),
      ),
    );

    const newTabs = navigate.mock.calls.filter(([{ sessionId }]) => sessionId !== BASE);
    // Main plus five new tabs; the remaining three load in the page itself.
    expect(newTabs).toHaveLength(5);
    expect(navigate.mock.calls.filter(([{ sessionId }]) => sessionId === BASE)).toHaveLength(3);
    expect(useBrowserTabSyncStore.getState().pending[BASE].opened).toHaveLength(5);
    for (const finish of pendingLoads) finish();
  });

  it('holds parallel agent opens to the limit and frees the slot once a load settles', async () => {
    const opens = Array.from({ length: 7 }, () => openBrowserTab(BASE, 'https://b.example'));
    await vi.waitFor(() => expect(pendingLoads).toHaveLength(5));
    for (const finish of pendingLoads) finish();

    const results = await Promise.all(opens);
    expect(results.filter((r) => r.tabId)).toHaveLength(5);
    expect(results.filter((r) => !r.tabId).map((r) => r.count)).toEqual([6, 6]);

    // Settled loads stop counting as in progress: main's list is the truth again.
    const next = openBrowserTab(BASE, 'https://c.example');
    await vi.waitFor(() => expect(pendingLoads).toHaveLength(6));
    pendingLoads[5]();
    await expect(next).resolves.toMatchObject({ tabId: expect.any(String) });
  });

  it('keeps room for the main tab in a fresh conversation that starts in a new tab', async () => {
    // Nothing is open yet: main's guest is created only when something navigates it.
    listPages.mockResolvedValue([]);

    const opens = Array.from({ length: 6 }, () => openBrowserTab(BASE, 'https://b.example'));
    await vi.waitFor(() => expect(pendingLoads).toHaveLength(5));
    for (const finish of pendingLoads) finish();

    const results = await Promise.all(opens);
    expect(results.filter((r) => r.tabId)).toHaveLength(5);
    expect(results.find((r) => !r.tabId)?.count).toBe(6);
  });
});
