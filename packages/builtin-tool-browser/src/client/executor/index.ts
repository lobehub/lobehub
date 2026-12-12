import type { BuiltinToolContext, BuiltinToolResult } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import type {
  BrowserClickArgs,
  BrowserFillArgs,
  BrowserNavigateArgs,
  BrowserPressArgs,
  BrowserScrollArgs,
  BrowserSetViewportArgs,
} from '../../types';
import { BrowserIdentifier } from '../../types';

const BrowserApiEnum = {
  click: 'click' as const,
  fill: 'fill' as const,
  navigate: 'navigate' as const,
  press: 'press' as const,
  readPage: 'readPage' as const,
  screenshot: 'screenshot' as const,
  scroll: 'scroll' as const,
  setViewport: 'setViewport' as const,
  snapshot: 'snapshot' as const,
};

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
 */
class BrowserExecutor extends BaseExecutor<typeof BrowserApiEnum> {
  readonly identifier = BrowserIdentifier;
  protected readonly apiEnum = BrowserApiEnum;

  navigate = async (params: BrowserNavigateArgs, ctx?: BuiltinToolContext) => {
    try {
      const sessionId = this.sessionIdOf(ctx);
      const { electronBrowserSidebarService } = await import('@/services/electron/browserSidebar');

      // The main process creates the page on demand, so there is nothing to wait
      // for and no UI to open first — a background agent navigates its own page.
      await this.revealBrowserTab(ctx);
      const result = await electronBrowserSidebarService.navigate({ sessionId, url: params.url });
      if (!result.success) return this.failure(result.error ?? 'Navigation failed');

      // Let the page settle before reporting where we landed.
      await this.waitForLoad(sessionId);
      const next = await electronBrowserSidebarService.getState({ sessionId });
      const loading = next.isLoading
        ? ' The page is still loading (some requests have not finished); its content may be incomplete, but snapshot/readPage work now.'
        : '';
      return this.success(
        `Opened ${next.url}${next.title ? ` — "${next.title}"` : ''}.${loading}`,
        {
          title: next.title,
          url: next.url,
        },
      );
    } catch (error) {
      return this.errorResult(error);
    }
  };

  snapshot = async (_params: object, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.snapshot({
        sessionId: this.sessionIdOf(ctx),
      });
      if (!result.success) return this.failure(result.error ?? 'Snapshot failed');

      const header = `Page: ${result.title ?? ''} (${result.url ?? ''})`;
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
      await this.revealBrowserTab(ctx);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.click({
        ref: params.ref,
        sessionId: this.sessionIdOf(ctx),
        x: params.x,
        y: params.y,
      });
      if (!result.success) return this.failure(result.error ?? 'Click failed');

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
      await this.revealBrowserTab(ctx);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.fill({
        oldText: params.oldText,
        ref: params.ref,
        sessionId: this.sessionIdOf(ctx),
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
      const result = await electronBrowserControlService.press({
        key: params.key,
        sessionId: this.sessionIdOf(ctx),
      });
      if (!result.success) return this.failure(result.error ?? 'Key press failed');
      return this.success(`Pressed ${params.key}.`);
    } catch (error) {
      return this.errorResult(error);
    }
  };

  setViewport = async (params: BrowserSetViewportArgs, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.setViewport({
        height: params.height,
        sessionId: this.sessionIdOf(ctx),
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
      const result = await electronBrowserControlService.scroll({
        dx: params.dx,
        dy: params.dy,
        sessionId: this.sessionIdOf(ctx),
      });
      if (!result.success) return this.failure(result.error ?? 'Scroll failed');
      return this.success(`Scrolled by ${params.dy}px.`);
    } catch (error) {
      return this.errorResult(error);
    }
  };

  screenshot = async (_params: object, ctx?: BuiltinToolContext) => {
    try {
      await this.revealBrowserTab(ctx);
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.screenshot({
        sessionId: this.sessionIdOf(ctx),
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

  readPage = async (_params: object, ctx?: BuiltinToolContext) => {
    try {
      const { electronBrowserControlService } = await import('@/services/electron/browserControl');
      const result = await electronBrowserControlService.readPage({
        sessionId: this.sessionIdOf(ctx),
      });
      if (!result.success) return this.failure(result.error ?? 'Read page failed');

      return this.success(
        `Page: ${result.title ?? ''} (${result.url ?? ''})\n${result.content ?? ''}`,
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
   * they expect the agent to be driving. A sub-agent runs inside its parent's
   * topic, so its thread gets a page of its own: concurrent sub-agents sharing
   * one page read each other's navigations.
   *
   * A tool call always runs inside a persisted topic (the topic is created
   * before the first tool ever executes), so a missing topicId means a caller
   * dropped it in transit — fail loudly rather than silently sharing one page.
   */
  private sessionIdOf(ctx?: BuiltinToolContext): string {
    if (!ctx?.topicId) throw new Error('Browser tool requires a topic context');
    const topicSession = `topic:${ctx.topicId}`;
    return ctx.isSubAgent && ctx.threadId ? `${topicSession}:thread:${ctx.threadId}` : topicSession;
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
  private async revealBrowserTab(ctx?: BuiltinToolContext) {
    const [{ useAgentStore }, { useChatStore }, { useGlobalStore }] = await Promise.all([
      import('@/store/agent'),
      import('@/store/chat'),
      import('@/store/global'),
    ]);
    if (!ctx?.agentId || useAgentStore.getState().activeAgentId !== ctx.agentId) return;
    if (!ctx.topicId || useChatStore.getState().activeTopicId !== ctx.topicId) return;
    // The panel shows the topic's page, not a sub-agent thread's.
    if (ctx.isSubAgent && ctx.threadId) return;

    const store = useGlobalStore.getState();
    store.toggleRightPanel(true);
    store.setWorkingSidebarTab('browser');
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
