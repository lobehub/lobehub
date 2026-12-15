'use client';

import type { BrowserSidebarOpenTabRequest } from '@lobechat/electron-client-ipc';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { memo, useCallback } from 'react';

import { electronBrowserControlService } from '@/services/electron/browserControl';
import { handleOpenTabRequest } from '@/services/electron/browserTabs';
import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';
import { invokeExecutor } from '@/store/tool/slices/builtin/executors';

import { toGatewayToolState } from './toGatewayToolState';

const BROWSER_IDENTIFIER = 'lobe-browser';

/**
 * Desktop-only bridge for cloud-agent (gateway) browser tool calls, and for
 * pages that open a new window.
 *
 * When an agent runs server-side, its browser tool calls are proxied back to
 * this device by the main process, which broadcasts `browserSidebarGatewayToolCall`.
 * Here we run the exact same client `browserExecutor` used for local runs (so
 * the mount / snapshot / click behavior has one source of truth) and report the
 * result back to the main process, keyed by requestId.
 */
const DesktopBrowserGatewayBridge = memo(() => {
  const handleToolCall = useCallback(
    async ({
      agentId,
      apiName,
      args,
      requestId,
      topicId,
    }: {
      agentId: string;
      apiName: string;
      args: Record<string, unknown>;
      requestId: string;
      topicId: string;
    }) => {
      try {
        // The executor keys the browser session off `topicId`, so it has to be
        // rebuilt into the context here — the run's own topic, not the topic the
        // user happens to be looking at.
        const result = await invokeExecutor(BROWSER_IDENTIFIER, apiName, args, {
          agentId,
          messageId: `gateway-${requestId}`,
          topicId,
        });
        await electronBrowserControlService.reportGatewayToolResult({
          requestId,
          result: {
            content: result.content,
            error: result.error,
            state: toGatewayToolState(apiName, result.state),
            success: result.success,
          },
        });
      } catch (error) {
        await electronBrowserControlService.reportGatewayToolResult({
          requestId,
          result: { content: (error as Error).message, success: false },
        });
      }
    },
    [],
  );

  useWatchBroadcast('browserSidebarGatewayToolCall', handleToolCall);

  // A page asked for a new window: it becomes a tab of the same conversation,
  // brought into view only when that conversation is the one on screen.
  const handleOpenTab = useCallback(async (request: BrowserSidebarOpenTabRequest) => {
    const activeTopicId = useChatStore.getState().activeTopicId;
    try {
      const tabKey = await handleOpenTabRequest(request, {
        activeBaseSessionId: activeTopicId ? `topic:${activeTopicId}` : undefined,
      });
      if (tabKey) useGlobalStore.getState().openWorkingSidebar(tabKey);
    } catch (error) {
      console.error('[BrowserSidebar] Failed to open a new tab:', error);
    }
  }, []);

  useWatchBroadcast('browserSidebarOpenTabRequested', handleOpenTab);

  return null;
});

DesktopBrowserGatewayBridge.displayName = 'DesktopBrowserGatewayBridge';

export default DesktopBrowserGatewayBridge;
