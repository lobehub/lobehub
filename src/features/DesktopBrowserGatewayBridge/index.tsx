'use client';

import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { memo, useCallback } from 'react';

import { electronBrowserControlService } from '@/services/electron/browserControl';
import { invokeExecutor } from '@/store/tool/slices/builtin/executors';

import { toGatewayToolState } from './toGatewayToolState';

const BROWSER_IDENTIFIER = 'lobe-browser';

/**
 * Desktop-only bridge for cloud-agent (gateway) browser tool calls.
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
      threadId,
      topicId,
    }: {
      agentId: string;
      apiName: string;
      args: Record<string, unknown>;
      requestId: string;
      threadId?: string;
      topicId: string;
    }) => {
      try {
        // The executor keys the browser session off `topicId`, so it has to be
        // rebuilt into the context here — the run's own topic, not the topic the
        // user happens to be looking at.
        const result = await invokeExecutor(BROWSER_IDENTIFIER, apiName, args, {
          agentId,
          // The server only sends a thread for a sub-agent run.
          isSubAgent: !!threadId,
          messageId: `gateway-${requestId}`,
          threadId,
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

  return null;
});

DesktopBrowserGatewayBridge.displayName = 'DesktopBrowserGatewayBridge';

export default DesktopBrowserGatewayBridge;
