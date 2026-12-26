import type { BrowserSidebarOpenTabRequest } from '@lobechat/electron-client-ipc';
import { nanoid } from '@lobechat/utils';
import { create } from 'zustand';

import { electronBrowserSidebarService } from './browserSidebar';
import { browserWebviewRegistry } from './browserWebviewRegistry';

/**
 * Browser tabs of one conversation.
 *
 * A conversation's main page keeps the plain conversation session
 * (`topic:<topicId>`); every further tab is `<that session>:tab:<tabId>`. The
 * Working Sidebar shows them as its `browser` / `browser:<tabId>` tabs, and the
 * agent addresses them by `tabId` (`main` for the main page).
 */
export const BROWSER_MAIN_TAB_ID = 'main';
const TAB_SEPARATOR = ':tab:';
/** Main page included. Each tab is a live guest process, so keep a conversation's share small. */
export const MAX_BROWSER_TABS_PER_CONVERSATION = 6;
/** A click that opens a new window reports it within this window. */
const OPENED_FROM_PAGE_TTL_MS = 5000;

export const browserTabSessionId = (baseSessionId: string, tabId: string) =>
  tabId === BROWSER_MAIN_TAB_ID ? baseSessionId : `${baseSessionId}${TAB_SEPARATOR}${tabId}`;

export const parseBrowserTabSession = (sessionId: string) => {
  const index = sessionId.indexOf(TAB_SEPARATOR);
  if (index < 0) return { baseSessionId: sessionId, tabId: BROWSER_MAIN_TAB_ID };
  return {
    baseSessionId: sessionId.slice(0, index),
    tabId: sessionId.slice(index + TAB_SEPARATOR.length),
  };
};

/** The Working Sidebar tab key that shows this tab. */
export const browserSidebarTabKey = (tabId: string) =>
  tabId === BROWSER_MAIN_TAB_ID ? 'browser' : `browser:${tabId}`;

// ==================== Sidebar sync ====================

interface PendingSidebarTabs {
  closed: string[];
  opened: string[];
}

/**
 * Tabs opened or closed outside the Working Sidebar (by the agent, or by a page
 * opening a new window), waiting for that conversation's sidebar to adopt
 * them. The sidebar only exists for the conversation on screen, so a run in a
 * background conversation leaves its tabs here until the user opens it.
 */
export const useBrowserTabSyncStore = create<{
  pending: Record<string, PendingSidebarTabs>;
}>(() => ({ pending: {} }));

const queueSidebarChange = (baseSessionId: string, tabId: string, change: 'close' | 'open') => {
  useBrowserTabSyncStore.setState(({ pending }) => {
    const current = pending[baseSessionId] ?? { closed: [], opened: [] };
    const tabKey = browserSidebarTabKey(tabId);
    const next =
      change === 'open'
        ? {
            closed: current.closed.filter((tab) => tab !== tabKey),
            opened: [...current.opened.filter((tab) => tab !== tabKey), tabKey],
          }
        : {
            closed: [...current.closed.filter((tab) => tab !== tabKey), tabKey],
            opened: current.opened.filter((tab) => tab !== tabKey),
          };
    return { pending: { ...pending, [baseSessionId]: next } };
  });
};

/** Hand the pending changes of one conversation to its sidebar, exactly once. */
export const takeSidebarTabChanges = (baseSessionId: string): PendingSidebarTabs | undefined => {
  const changes = useBrowserTabSyncStore.getState().pending[baseSessionId];
  if (!changes) return undefined;
  useBrowserTabSyncStore.setState(({ pending }) => {
    const { [baseSessionId]: _taken, ...rest } = pending;
    return { pending: rest };
  });
  return changes;
};

// ==================== Agent focus ====================

/** The tab each conversation's agent works in when a call names none. */
const agentTabs = new Map<string, string>();

export const getAgentTab = (baseSessionId: string) =>
  agentTabs.get(baseSessionId) ?? BROWSER_MAIN_TAB_ID;

export const setAgentTab = (baseSessionId: string, tabId: string) => {
  if (tabId === BROWSER_MAIN_TAB_ID) agentTabs.delete(baseSessionId);
  else agentTabs.set(baseSessionId, tabId);
};

// ==================== Open / close ====================

export const listBrowserTabs = async (baseSessionId: string) => {
  const pages = await electronBrowserSidebarService.listPages({ sessionId: baseSessionId });
  return pages.map((page) => ({ ...page, tabId: parseBrowserTabSession(page.sessionId).tabId }));
};

/**
 * Tabs minted but not registered in main yet, with the promise of their
 * registration. A guest registers only once it has been created, so a burst of
 * opens (a page calling `window.open` in a loop, parallel agent calls) would
 * otherwise all read the same page list and each pass the limit, and a tab just
 * handed to the agent would look closed to its next call.
 */
const creatingTabs = new Map<string, Map<string, Promise<void>>>();

/**
 * Mint a tab when the conversation has room for it, counting the tabs still
 * being created. Everything after the list read runs synchronously, so a
 * concurrent reservation already sees this one.
 */
const reserveTab = async (baseSessionId: string): Promise<{ count: number; tabId?: string }> => {
  const listed = await listBrowserTabs(baseSessionId);
  const creating = creatingTabs.get(baseSessionId) ?? new Map<string, Promise<void>>();
  // Main always counts: it is addressable before its guest exists, and
  // navigating it later creates that guest outside this check.
  const count = new Set([
    BROWSER_MAIN_TAB_ID,
    ...listed.map((tab) => tab.tabId),
    ...creating.keys(),
  ]).size;
  if (count >= MAX_BROWSER_TABS_PER_CONVERSATION) return { count };

  const tabId = nanoid();
  // Registered by `loadInTab`, which runs right after.
  creating.set(tabId, Promise.resolve());
  creatingTabs.set(baseSessionId, creating);
  queueSidebarChange(baseSessionId, tabId, 'open');
  return { count: count + 1, tabId };
};

/**
 * Settles once a tab still being created has registered in main (or failed
 * to); right away for any other tab.
 */
export const waitForTabRegistered = async (baseSessionId: string, tabId: string) => {
  await creatingTabs.get(baseSessionId)?.get(tabId);
};

/** Load a reserved tab; once `navigate` settles its guest is registered (or gone). */
const loadInTab = (baseSessionId: string, tabId: string, url: string) => {
  const sessionId = browserTabSessionId(baseSessionId, tabId);
  // The guest registers in main when `ensure` resolves, well before the page loads.
  const registered = browserWebviewRegistry.ensure(sessionId).then(
    () => undefined,
    () => undefined,
  );
  creatingTabs.get(baseSessionId)?.set(tabId, registered);

  return electronBrowserSidebarService.navigate({ sessionId, url }).finally(() => {
    const creating = creatingTabs.get(baseSessionId);
    creating?.delete(tabId);
    if (creating?.size === 0) creatingTabs.delete(baseSessionId);
  });
};

/**
 * Open `url` in a new tab. Its guest is created on demand by `navigate`.
 * Without room, nothing is opened and `count` says how many tabs are open.
 */
export const openBrowserTab = async (baseSessionId: string, url: string) => {
  const { count, tabId } = await reserveTab(baseSessionId);
  if (!tabId) return { count };
  const result = await loadInTab(baseSessionId, tabId, url);
  return { count, result, tabId };
};

export const closeBrowserTab = (baseSessionId: string, tabId: string) => {
  if (tabId === BROWSER_MAIN_TAB_ID) return;
  browserWebviewRegistry.release(browserTabSessionId(baseSessionId, tabId));
  queueSidebarChange(baseSessionId, tabId, 'close');
  if (getAgentTab(baseSessionId) === tabId) setAgentTab(baseSessionId, BROWSER_MAIN_TAB_ID);
};

/**
 * The user closed sidebar tabs: an extra tab's page goes with it, as in any browser.
 *
 * The agent's current tab is left pointing at a closed tab on purpose: its next
 * call then fails once, telling it the tab is gone, instead of quietly acting on
 * main with refs read from the closed page.
 */
export const releaseClosedSidebarTabs = (baseSessionId: string, sidebarTabs: string[]) => {
  for (const tab of sidebarTabs) {
    if (!tab.startsWith('browser:')) continue;
    browserWebviewRegistry.release(
      browserTabSessionId(baseSessionId, tab.slice('browser:'.length)),
    );
  }
};

// ==================== Pages opening new windows ====================

const openedFromPage = new Map<string, { at: number; tabId: Promise<string | undefined> }>();

/**
 * The tab a page opened (link with `target=_blank`, `window.open`) since the
 * last call, so a click can tell the agent where its result went.
 */
export const takeTabOpenedFromPage = async (
  openerSessionId: string,
): Promise<string | undefined> => {
  const opened = openedFromPage.get(openerSessionId);
  openedFromPage.delete(openerSessionId);
  if (!opened || Date.now() - opened.at > OPENED_FROM_PAGE_TTL_MS) return undefined;
  return opened.tabId;
};

/** Drop whatever a page opened before an action, so the action reports only its own. */
export const forgetTabOpenedFromPage = (openerSessionId: string) => {
  openedFromPage.delete(openerSessionId);
};

const openFromPage = async ({
  openerSessionId,
  url,
}: BrowserSidebarOpenTabRequest): Promise<string | undefined> => {
  const { baseSessionId } = parseBrowserTabSession(openerSessionId);
  const { tabId } = baseSessionId.startsWith('topic:')
    ? await reserveTab(baseSessionId)
    : { tabId: undefined };
  if (!tabId) {
    await electronBrowserSidebarService.navigate({ sessionId: openerSessionId, url });
    return undefined;
  }

  // Resolve with the tab right away; the click that opened it should not wait for the load.
  void loadInTab(baseSessionId, tabId, url).catch((error) => {
    console.error('[BrowserSidebar] Failed to load a new tab:', error);
  });
  return tabId;
};

/**
 * A page asked for a new window. A conversation's page gets a new tab next to
 * it; a page outside a conversation, or one whose conversation is at its tab
 * limit, loads the link itself as before.
 *
 * Resolves with the new tab's sidebar key when it should be brought into view:
 * its conversation is the one on screen once the tab exists. That is read only
 * then, since the user may switch conversations while the tab is being created.
 */
export const handleOpenTabRequest = (
  request: BrowserSidebarOpenTabRequest,
  { getActiveBaseSessionId }: { getActiveBaseSessionId: () => string | undefined },
): Promise<string | undefined> => {
  const opened = openFromPage(request);
  // Recorded synchronously: this request arrives ahead of the reply to the
  // click that caused it, and that click is about to ask.
  openedFromPage.set(request.openerSessionId, { at: Date.now(), tabId: opened });

  const { baseSessionId } = parseBrowserTabSession(request.openerSessionId);
  return opened.then((tabId) =>
    tabId && baseSessionId === getActiveBaseSessionId() ? browserSidebarTabKey(tabId) : undefined,
  );
};
