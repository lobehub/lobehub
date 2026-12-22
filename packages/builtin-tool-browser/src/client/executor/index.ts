import type { BuiltinToolContext, BuiltinToolResult } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import type {
  BrowserClickArgs,
  BrowserFillArgs,
  BrowserNavigateArgs,
  BrowserPageArgs,
  BrowserPressArgs,
  BrowserScrollArgs,
  BrowserSetViewportArgs,
  BrowserTabArgs,
} from '../../types';
import { BrowserIdentifier } from '../../types';

/** Mirrors `BROWSER_MAIN_TAB_ID` of the desktop tab service. */
const MAIN_TAB_ID = 'main';

const BrowserApiEnum = {
  click: 'click' as const,
  closeTab: 'closeTab' as const,
  fill: 'fill' as const,
  listTabs: 'listTabs' as const,
  navigate: 'navigate' as const,
  press: 'press' as const,
  readPage: 'readPage' as const,
  screenshot: 'screenshot' as const,
  scroll: 'scroll' as const,
  setViewport: 'setViewport' as const,
  snapshot: 'snapshot' as const,
  switchTab: 'switchTab' as const,
};

/** A page of the conversation an action runs against. */
interface TabTarget {
  baseSessionId: string;
  sessionId: string;
  tabId: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const mediaTypeOf = (dataUrl: string) =>
  dataUrl.match(/^data:(image\/[\w.+-]+);/)?.[1] ?? 'image/jpeg';

/**
 * Browser Tool Executor (client / desktop only)
 *
 * Drives the in-app browser through the Electron IPC control gateway. Pages are
 * owned by the main process and keyed by session (`topic:<topicId>`), so every
 * topic drives its own page whether or not the user is watching it — a run in a
 * background topic never touches the page in front of the user, and two topics
 * of the same agent no longer trample each other's page.
 *
 * A topic can hold several tabs (`topic:<topicId>:tab:<tabId>`, the main one
 * keeping the plain key). A call without `tabId` acts on the agent's current
 * tab; naming one makes it current.
 */
class BrowserExecutor extends BaseExecutor<typeof BrowserApiEnum> {
  readonly identifier = BrowserIdentifier;
  protected readonly apiEnum = BrowserApiEnum;

  navigate = async (params: BrowserNavigateArgs, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserSidebarService } = await import('@/services/electron/browserSidebar');
      const tabs = await import('@/services/electron/browserTabs');

      let target: TabTarget;
      if (params.newTab) {
        const baseSessionId = this.baseSessionIdOf(ctx);
        // The limit is checked and the tab reserved in one step, so parallel
        // calls cannot overshoot it. The page itself is created on demand.
        const { count, result, tabId } = await tabs.openBrowserTab(baseSessionId, params.url);
        if (!tabId || !result) {
          return this.failure(
            `This conversation already has ${count} tabs open, the most it can hold. Close one with closeTab, or navigate an open tab instead.`,
          );
        }
        tabs.setAgentTab(baseSessionId, tabId);
        target = {
          baseSessionId,
          sessionId: tabs.browserTabSessionId(baseSessionId, tabId),
          tabId,
        };
        await this.revealBrowserTab(ctx, tabId);
        if (!result.success) return this.failure(result.error ?? 'Navigation failed');
      } else {
        target = await this.targetOf(ctx, params.tabId);
        // The main process creates the page on demand, so there is nothing to wait
        // for and no UI to open first — a background agent navigates its own page.
        await this.revealBrowserTab(ctx, target.tabId);
        const result = await electronBrowserSidebarService.navigate({
          sessionId: target.sessionId,
          url: params.url,
        });
        if (!result.success) return this.failure(result.error ?? 'Navigation failed');
      }

      // Let the page settle before reporting where we landed.
      await this.waitForLoad(target.sessionId);
      const next = await electronBrowserSidebarService.getState({ sessionId: target.sessionId });
      const loading = next.isLoading
        ? ' The page is still loading (some requests have not finished); its content may be incomplete, but snapshot/readPage work now.'
        : '';
      const where = params.newTab ? ` in new tab ${target.tabId} (now your current tab)` : '';
      return this.success(
        `Opened ${next.url}${next.title ? ` — "${next.title}"` : ''}${where}.${loading}`,
        {
          ...(params.newTab && { tabId: target.tabId }),
          title: next.title,
          url: next.url,
        },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  listTabs = async (_params: object, ctx?: BuiltinToolContext) => {
    try {
      const tabs = await import('@/services/electron/browserTabs');
      const baseSessionId = this.baseSessionIdOf(ctx);
      const current = tabs.getAgentTab(baseSessionId);
      const open = await tabs.listBrowserTabs(baseSessionId);
      // The main tab always exists for the agent: navigate creates it on demand.
      const list = open.some((tab) => tab.tabId === tabs.BROWSER_MAIN_TAB_ID)
        ? open
        : [{ tabId: tabs.BROWSER_MAIN_TAB_ID, title: '', url: 'about:blank' }, ...open];

      const lines = list.map(
        (tab) =>
          `- ${tab.tabId}${tab.tabId === current ? ' (current)' : ''}: ${tab.title ? `"${tab.title}" ` : ''}${tab.url || 'about:blank'}`,
      );
      return this.success(
        `${list.length} tab${list.length === 1 ? '' : 's'} open (at most ${tabs.MAX_BROWSER_TABS_PER_CONVERSATION}):\n${lines.join('\n')}`,
        {
          current,
          tabs: list.map(({ tabId, title, url }) => ({ tabId, title, url })),
        },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  switchTab = async (params: BrowserTabArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params.tabId);
      await this.revealBrowserTab(ctx, target.tabId);
      const { electronBrowserSidebarService } = await import('@/services/electron/browserSidebar');
      const state = await electronBrowserSidebarService.getState({ sessionId: target.sessionId });
      return this.success(
        `Switched to tab ${target.tabId}: ${state.title ? `"${state.title}" ` : ''}${state.url || 'about:blank'}. Take a snapshot before acting on it.`,
        { tabId: target.tabId, title: state.title, url: state.url },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  closeTab = async (params: BrowserTabArgs, ctx?: BuiltinToolContext) => {
    try {
      const tabs = await import('@/services/electron/browserTabs');
      const baseSessionId = this.baseSessionIdOf(ctx);
      if (params.tabId === tabs.BROWSER_MAIN_TAB_ID) {
        return this.failure('The main tab cannot be closed. Navigate it to another page instead.');
      }
      const open = await tabs.listBrowserTabs(baseSessionId);
      if (!open.some((tab) => tab.tabId === params.tabId)) {
        return this.failure(`Tab ${params.tabId} is not open. Call listTabs to see the open tabs.`);
      }

      const wasCurrent = tabs.getAgentTab(baseSessionId) === params.tabId;
      tabs.closeBrowserTab(baseSessionId, params.tabId);
      const current = tabs.getAgentTab(baseSessionId);
      if (wasCurrent) await this.revealBrowserTab(ctx, current);
      return this.success(`Closed tab ${params.tabId}. Your current tab is ${current}.`, {
        tabId: params.tabId,
      });
    } catch (error) {
      return this.errorResult(error);
    }
  };

  snapshot = async (params: BrowserPageArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params?.tabId);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.snapshot({
        sessionId: target.sessionId,
      });
      if (!result.success) return this.failure(result.error ?? 'Snapshot failed');

      const header = `Page${this.tabLabel(target)}: ${result.title ?? ''} (${result.url ?? ''})`;
      // A page with nothing interactive in view (an image, a JSON response, a
      // plain-text document) yields an empty snapshot. That is an answer, not a
      // failure — reporting it as one sent agents into retry loops.
      if (!result.snapshot) {
        return this.success(
          `${header}\nNo interactive elements (links, buttons, form fields, headings) are visible on this page. Use readPage to read its text, or screenshot to see it.`,
          { snapshot: '', title: result.title, url: result.url },
        );
      }

      return this.success(`${header}\n${result.snapshot}`, {
        snapshot: result.snapshot,
        title: result.title,
        url: result.url,
      });
    } catch (error) {
      return this.errorResult(error);
    }
  };

  click = async (params: BrowserClickArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params.tabId);
      await this.revealBrowserTab(ctx, target.tabId);
      const { forgetTabOpenedFromPage } = await import('@/services/electron/browserTabs');
      forgetTabOpenedFromPage(target.sessionId);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.click({
        ref: params.ref,
        sessionId: target.sessionId,
        x: params.x,
        y: params.y,
      });
      if (!result.success) return this.failure(result.error ?? 'Click failed');

      // A `target=_blank` link or `window.open` lands in a new tab, not here.
      const openedTabId = await this.tabOpenedBy(target);
      if (openedTabId) {
        const { setAgentTab } = await import('@/services/electron/browserTabs');
        setAgentTab(target.baseSessionId, openedTabId);
        await this.revealBrowserTab(ctx, openedTabId);
        return this.success(
          `Clicked${params.ref ? ` ${params.ref}` : ''}. The page opened a new tab ${openedTabId}, which is now your current tab; tab ${target.tabId} is still at ${result.url}. Take a snapshot to see the new tab.`,
          { tabId: openedTabId, title: result.title, url: result.url },
        );
      }

      return this.success(
        `Clicked${params.ref ? ` ${params.ref}` : ''}. Now at ${result.url}${result.title ? ` — "${result.title}"` : ''}. Take a new snapshot if the page changed.`,
        { title: result.title, url: result.url },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  fill = async (params: BrowserFillArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params.tabId);
      await this.revealBrowserTab(ctx, target.tabId);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.fill({
        oldText: params.oldText,
        ref: params.ref,
        sessionId: target.sessionId,
        submit: params.submit,
        text: params.text,
      });
      if (!result.success) return this.failure(result.error ?? 'Fill failed');

      if (params.oldText !== undefined) {
        return this.success(
          `Replaced "${params.oldText}" with "${params.text}" in ${params.ref} and read it back.`,
        );
      }
      return this.success(
        `Filled ${params.ref} with "${params.text}"${params.submit ? ' and pressed Enter' : ''}.`,
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  press = async (params: BrowserPressArgs, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const { sessionId } = await this.targetOf(ctx, params.tabId);
      const result = await electronBrowserControlService.press({ key: params.key, sessionId });
      if (!result.success) return this.failure(result.error ?? 'Key press failed');
      return this.success(`Pressed ${params.key}.`);
    } catch (error) {
      return this.errorResult(error);
    }
  };

  setViewport = async (params: BrowserSetViewportArgs, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const { sessionId } = await this.targetOf(ctx, params.tabId);
      const result = await electronBrowserControlService.setViewport({
        height: params.height,
        sessionId,
        width: params.width,
      });
      if (!result.success) return this.failure(result.error ?? 'Setting the viewport failed');

      if (params.width === undefined && params.height === undefined) {
        return this.success('Viewport reset to the browser panel size.');
      }
      const scale = result.scale ?? 1;
      const fitted =
        scale < 1
          ? ` The panel shows it at ${Math.round(scale * 100)}%, so screenshots come out at that scale.`
          : '';
      return this.success(`Viewport set to ${params.width}×${params.height}.${fitted}`);
    } catch (error) {
      return this.errorResult(error);
    }
  };

  scroll = async (params: BrowserScrollArgs, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const { sessionId } = await this.targetOf(ctx, params.tabId);
      const result = await electronBrowserControlService.scroll({
        dx: params.dx,
        dy: params.dy,
        sessionId,
      });
      if (!result.success) return this.failure(result.error ?? 'Scroll failed');
      return this.success(`Scrolled by ${params.dy}px.`);
    } catch (error) {
      return this.errorResult(error);
    }
  };

  screenshot = async (params: BrowserPageArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params?.tabId);
      await this.revealBrowserTab(ctx, target.tabId);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.screenshot({
        sessionId: target.sessionId,
      });
      if (!result.success || !result.dataUrl)
        return this.failure(result.error ?? 'Screenshot failed');

      return this.success(
        `Screenshot captured (${result.width}×${result.height}) and shown to the user.`,
        // `images` is what the context engine turns into the model's image part;
        // a bare `dataUrl` only ever reached the chat render.
        {
          height: result.height,
          images: [{ mediaType: mediaTypeOf(result.dataUrl), url: result.dataUrl }],
          width: result.width,
        },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  readPage = async (params: BrowserPageArgs, ctx?: BuiltinToolContext) => {
    try {
      const target = await this.targetOf(ctx, params?.tabId);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.readPage({
        sessionId: target.sessionId,
      });
      if (!result.success) return this.failure(result.error ?? 'Read page failed');

      return this.success(
        `Page${this.tabLabel(target)}: ${result.title ?? ''} (${result.url ?? ''})\n${result.content ?? ''}`,
        { content: result.content ?? '', title: result.title, url: result.url },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  // ==================== Helpers ====================

  /**
   * The single place a browser session key is minted, for all three execution
   * paths (local runtime, cloud gateway, CC MCP). Keyed by topic, not agent: a
   * topic is what the user sees as "this conversation", so its page is the one
   * they expect the agent to be driving.
   *
   * A tool call always runs inside a persisted topic (the topic is created
   * before the first tool ever executes), so a missing topicId means a caller
   * dropped it in transit — fail loudly rather than silently sharing one page.
   */
  private baseSessionIdOf(ctx?: BuiltinToolContext): string {
    if (!ctx?.topicId) throw new Error('Browser tool requires a topic context');
    return `topic:${ctx.topicId}`;
  }

  /**
   * The page a call acts on: the named tab, which becomes the agent's current
   * one, or else the current tab. The main tab always resolves (navigate
   * creates its page on demand); any other tab must still be open — the user
   * may have closed it.
   */
  private async targetOf(ctx: BuiltinToolContext | undefined, tabId?: string): Promise<TabTarget> {
    const baseSessionId = this.baseSessionIdOf(ctx);
    const tabs = await import('@/services/electron/browserTabs');
    const requested = tabId || tabs.getAgentTab(baseSessionId);
    const target = {
      baseSessionId,
      sessionId: tabs.browserTabSessionId(baseSessionId, requested),
      tabId: requested,
    };
    if (requested === tabs.BROWSER_MAIN_TAB_ID) {
      if (tabId) tabs.setAgentTab(baseSessionId, requested);
      return target;
    }

    // A tab a page just opened is handed over before its guest registers.
    await tabs.waitForTabRegistered(baseSessionId, requested);
    const open = await tabs.listBrowserTabs(baseSessionId);
    if (!open.some((tab) => tab.tabId === requested)) {
      if (!tabId) {
        // The current tab went away (the user closed it, or it was unloaded to
        // free memory): fall back, but say so rather than silently acting on a
        // different page.
        tabs.setAgentTab(baseSessionId, tabs.BROWSER_MAIN_TAB_ID);
        throw new Error(
          `Your current tab ${requested} is no longer open (closed by the user or unloaded), so your current tab is now main. Call listTabs, then snapshot before acting.`,
        );
      }
      throw new Error(`Tab ${requested} is not open. Call listTabs to see the open tabs.`);
    }
    if (tabId) tabs.setAgentTab(baseSessionId, requested);
    return target;
  }

  /** Marks output from a tab other than main, so parallel tabs stay apart. */
  private tabLabel({ tabId }: TabTarget): string {
    return tabId === MAIN_TAB_ID ? '' : ` [tab ${tabId}]`;
  }

  /** The tab this page opened during the action (`target=_blank`, `window.open`), if any. */
  private async tabOpenedBy(target: TabTarget): Promise<string | undefined> {
    const { takeTabOpenedFromPage } = await import('@/services/electron/browserTabs');
    return takeTabOpenedFromPage(target.sessionId);
  }

  /**
   * Keep the user in the loop — but only for the run they are actually looking
   * at. Revealing the panel for a background run would yank the user's view to
   * something they didn't ask about, and (before pages were main-process owned)
   * it was how a background agent ended up driving the foreground page.
   *
   * The topic must match too, not just the agent: the panel shows the *active*
   * topic's page, so revealing it for a sibling topic of the same agent would
   * present a blank page while the real action happens out of sight.
   */
  private async revealBrowserTab(ctx: BuiltinToolContext | undefined, tabId: string) {
    const [{ useAgentStore }, { useChatStore }, { useGlobalStore }] = await Promise.all([
      import('@/store/agent'),
      import('@/store/chat'),
      import('@/store/global'),
    ]);
    if (!ctx?.agentId || useAgentStore.getState().activeAgentId !== ctx.agentId) return;
    if (!ctx.topicId || useChatStore.getState().activeTopicId !== ctx.topicId) return;

    const { browserSidebarTabKey } = await import('@/services/electron/browserTabs');
    const store = useGlobalStore.getState();
    store.toggleRightPanel(true);
    store.setWorkingSidebarTab(browserSidebarTabKey(tabId));
  }

  private async waitForLoad(sessionId: string, timeoutMs = 8000): Promise<void> {
    const { electronBrowserSidebarService } = await import('@/services/electron/browserSidebar');
    const deadline = Date.now() + timeoutMs;
    // Give the navigation a beat to start before sampling isLoading.
    await sleep(500);
    while (Date.now() < deadline) {
      const state = await electronBrowserSidebarService.getState({ sessionId });
      if (!state.isLoading) return;
      await sleep(300);
    }
  }

  private success(content: string, state?: unknown): BuiltinToolResult {
    return { content, state, success: true };
  }

  private failure(message: string): BuiltinToolResult {
    return {
      content: message,
      error: { message, type: 'PluginServerError' },
      success: false,
    };
  }

  private errorResult(error: unknown): BuiltinToolResult {
    const message = (error as Error).message;
    return {
      content: message,
      error: { body: error, message, type: 'PluginServerError' },
      success: false,
    };
  }
}

// Export the executor instance for registration
export const browserExecutor = new BrowserExecutor();
