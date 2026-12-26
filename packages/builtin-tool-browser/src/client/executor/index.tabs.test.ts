import { beforeEach, describe, expect, it, vi } from 'vitest';

const { click, ensure, getState, listPages, navigate, release, snapshot } = vi.hoisted(() => ({
  click: vi.fn(),
  ensure: vi.fn(),
  getState: vi.fn(),
  listPages: vi.fn(),
  navigate: vi.fn(),
  release: vi.fn(),
  snapshot: vi.fn(),
}));

vi.mock('@/services/electron/browserControl', () => ({
  electronBrowserControlService: { click, snapshot },
}));
vi.mock('@/services/electron/browserSidebar', () => ({
  electronBrowserSidebarService: { getState, listPages, navigate },
}));
vi.mock('@/services/electron/browserWebviewRegistry', () => ({
  browserWebviewRegistry: { ensure, release },
}));

vi.mock('@/store/agent', () => ({ useAgentStore: { getState: () => ({}) } }));
vi.mock('@/store/chat', () => ({ useChatStore: { getState: () => ({}) } }));
vi.mock('@/store/global', () => ({ useGlobalStore: { getState: () => ({}) } }));

const ctx = { agentId: 'agt_1', topicId: 'tpc_1' } as any;
const BASE = 'topic:tpc_1';

/** The pages main reports as open for this conversation. */
let openPages: { sessionId: string; title?: string; url: string }[];

const page = (sessionId: string, url: string, title = '') => ({ sessionId, title, url });

beforeEach(async () => {
  vi.clearAllMocks();
  openPages = [page(BASE, 'https://a.example', 'A')];
  listPages.mockImplementation(async () => openPages);
  // A guest is listed by main once `ensure` has created and registered it.
  ensure.mockImplementation(async (sessionId: string) => {
    if (!openPages.some((p) => p.sessionId === sessionId)) openPages.push(page(sessionId, ''));
  });
  navigate.mockImplementation(async ({ sessionId, url }) => {
    if (!openPages.some((p) => p.sessionId === sessionId)) openPages.push(page(sessionId, url));
    return { success: true };
  });
  getState.mockImplementation(async ({ sessionId }) => ({
    isLoading: false,
    sessionId,
    title: '',
    url: openPages.find((p) => p.sessionId === sessionId)?.url ?? 'about:blank',
  }));
  snapshot.mockResolvedValue({ snapshot: '- link "Next" [ref=e1]', success: true, title: 'T' });

  // The agent's current tab is module state; start every test on main.
  const { setAgentTab } = await import('@/services/electron/browserTabs');
  setAgentTab(BASE, 'main');
});

describe('browserExecutor tabs', () => {
  it('opens a new tab and keeps the current page', async () => {
    const { browserExecutor } = await import('./index');

    const result = await browserExecutor.navigate({ newTab: true, url: 'https://b.example' }, ctx);

    expect(result.success).toBe(true);
    const tabId = (result.state as { tabId: string }).tabId;
    expect(tabId).toMatch(/^\w{8}$/);
    expect(navigate).toHaveBeenCalledWith({
      sessionId: `${BASE}:tab:${tabId}`,
      url: 'https://b.example',
    });
    // The main page was not navigated away.
    expect(navigate).not.toHaveBeenCalledWith(expect.objectContaining({ sessionId: BASE }));
    expect(result.content).toContain(`in new tab ${tabId} (now your current tab)`);
  });

  it('acts on the new tab afterwards, and on main once named', async () => {
    const { browserExecutor } = await import('./index');
    const opened = await browserExecutor.navigate({ newTab: true, url: 'https://b.example' }, ctx);
    const tabId = (opened.state as { tabId: string }).tabId;

    const onNewTab = await browserExecutor.snapshot({}, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: `${BASE}:tab:${tabId}` });
    expect(onNewTab.content).toContain(`Page [tab ${tabId}]:`);

    await browserExecutor.snapshot({ tabId: 'main' }, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: BASE });
    // Naming main made it current again.
    await browserExecutor.snapshot({}, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: BASE });
  });

  it('lists the open tabs with the current one marked', async () => {
    openPages.push(page(`${BASE}:tab:xyz12345`, 'https://b.example', 'B'));
    const { browserExecutor } = await import('./index');
    await browserExecutor.switchTab({ tabId: 'xyz12345' }, ctx);

    const result = await browserExecutor.listTabs({}, ctx);

    expect(result.content).toBe(
      [
        '2 tabs open (at most 6):',
        '- main: "A" https://a.example',
        '- xyz12345 (current): "B" https://b.example',
      ].join('\n'),
    );
  });

  it('refuses a seventh tab', async () => {
    for (let i = 1; i < 6; i += 1) openPages.push(page(`${BASE}:tab:t${i}`, 'https://x.example'));
    const { browserExecutor } = await import('./index');

    const result = await browserExecutor.navigate({ newTab: true, url: 'https://b.example' }, ctx);

    expect(result.success).toBe(false);
    expect(result.content).toContain('closeTab');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('closes a tab and falls back to main', async () => {
    openPages.push(page(`${BASE}:tab:xyz12345`, 'https://b.example'));
    const { browserExecutor } = await import('./index');
    await browserExecutor.switchTab({ tabId: 'xyz12345' }, ctx);

    const result = await browserExecutor.closeTab({ tabId: 'xyz12345' }, ctx);

    expect(release).toHaveBeenCalledWith(`${BASE}:tab:xyz12345`);
    expect(result.content).toBe('Closed tab xyz12345. Your current tab is main.');
    await browserExecutor.snapshot({}, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: BASE });
  });

  it('will not close the main tab', async () => {
    const { browserExecutor } = await import('./index');

    const result = await browserExecutor.closeTab({ tabId: 'main' }, ctx);

    expect(result.success).toBe(false);
    expect(release).not.toHaveBeenCalled();
  });

  it('says so when the current tab was closed by the user instead of acting elsewhere', async () => {
    openPages.push(page(`${BASE}:tab:xyz12345`, 'https://b.example'));
    const { browserExecutor } = await import('./index');
    await browserExecutor.switchTab({ tabId: 'xyz12345' }, ctx);
    openPages = openPages.filter((p) => p.sessionId === BASE);

    const result = await browserExecutor.snapshot({}, ctx);

    expect(result.success).toBe(false);
    expect(result.content).toContain('xyz12345 is no longer open');
    expect(snapshot).not.toHaveBeenCalled();
    // The next call works on main.
    await browserExecutor.snapshot({}, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: BASE });
  });

  it('reports a current tab the user closed from the sidebar instead of acting on main', async () => {
    openPages.push(page(`${BASE}:tab:xyz12345`, 'https://b.example'));
    const { browserExecutor } = await import('./index');
    await browserExecutor.switchTab({ tabId: 'xyz12345' }, ctx);
    const { releaseClosedSidebarTabs } = await import('@/services/electron/browserTabs');

    // The sidebar closes the tab: its guest is released and main forgets the page.
    releaseClosedSidebarTabs(BASE, ['browser:xyz12345']);
    openPages = openPages.filter((p) => p.sessionId === BASE);
    const result = await browserExecutor.click({ ref: 'e1' }, ctx);

    expect(release).toHaveBeenCalledWith(`${BASE}:tab:xyz12345`);
    expect(result.success).toBe(false);
    expect(result.content).toContain('xyz12345 is no longer open');
    expect(click).not.toHaveBeenCalled();
  });

  it('moves to the tab a clicked link opened', async () => {
    const { handleOpenTabRequest } = await import('@/services/electron/browserTabs');
    click.mockImplementation(async () => {
      // The page's new-window request reaches the renderer while the click runs.
      void handleOpenTabRequest(
        { openerSessionId: BASE, url: 'https://b.example' },
        { getActiveBaseSessionId: () => undefined },
      );
      return { success: true, title: 'A', url: 'https://a.example' };
    });
    const { browserExecutor } = await import('./index');

    const result = await browserExecutor.click({ ref: 'e1' }, ctx);

    const tabId = (result.state as { tabId: string }).tabId;
    expect(result.content).toContain(`opened a new tab ${tabId}, which is now your current tab`);
    await browserExecutor.snapshot({}, ctx);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: `${BASE}:tab:${tabId}` });
  });

  it('waits for a popup tab to register instead of reporting it closed', async () => {
    const { handleOpenTabRequest } = await import('@/services/electron/browserTabs');
    // The new guest takes a while to initialize and register in main.
    ensure.mockImplementation(
      (sessionId: string) =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            openPages.push(page(sessionId, 'https://b.example'));
            resolve();
          }, 30),
        ),
    );
    navigate.mockImplementation(async ({ sessionId }) => {
      await ensure(sessionId);
      return { success: true };
    });
    click.mockImplementation(async () => {
      void handleOpenTabRequest(
        { openerSessionId: BASE, url: 'https://b.example' },
        { getActiveBaseSessionId: () => undefined },
      );
      return { success: true, title: 'A', url: 'https://a.example' };
    });
    const { browserExecutor } = await import('./index');

    const clicked = await browserExecutor.click({ ref: 'e1' }, ctx);
    const tabId = (clicked.state as { tabId: string }).tabId;
    const result = await browserExecutor.snapshot({}, ctx);

    expect(result.success).toBe(true);
    expect(snapshot).toHaveBeenLastCalledWith({ sessionId: `${BASE}:tab:${tabId}` });
  });

  it('does not credit a click with a tab the page opened before it', async () => {
    const { handleOpenTabRequest } = await import('@/services/electron/browserTabs');
    await handleOpenTabRequest(
      { openerSessionId: BASE, url: 'https://b.example' },
      { getActiveBaseSessionId: () => undefined },
    );
    click.mockResolvedValue({ success: true, title: 'A', url: 'https://a.example' });
    const { browserExecutor } = await import('./index');

    const result = await browserExecutor.click({ ref: 'e1' }, ctx);

    expect(result.content).toBe(
      'Clicked e1. Now at https://a.example — "A". Take a new snapshot if the page changed.',
    );
  });
});
