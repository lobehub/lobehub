import { useEffect, useState } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import type { McpAppResult } from '@/libs/mcp/catalog';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useToolStore } from '@/store/tool';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/slices/auth/selectors';

import { connectorForTool } from './connectorForTool';

interface View {
  agentId?: string | null;
  apiName?: string;
  enabled: boolean;
  identifier?: string;
  messageId?: string;
  toolCallId: string;
}

/** Private App data stays in this mounted view. It is never added to the
 * shared message, tool payload replica, or a long-lived query cache. */
export function useLoopMcpApp(state: unknown, options: View) {
  const { agentId, apiName, enabled, identifier, messageId, toolCallId } = options;
  const workspace = useActiveWorkspaceId();
  const user = useUserStore(userProfileSelectors.userId);
  const apps = useServerConfigStore(serverConfigSelectors.enableMcpApps);
  const marked =
    !!state && typeof state === 'object' && 'loopMcpApp' in state && state.loopMcpApp === true;
  const installation = useToolStore((s) => {
    if (!marked || !enabled || !identifier || !apiName) return;
    const connector = connectorForTool(identifier, agentId ?? undefined)(s);
    if (!connector) return;
    const tool = connector.tools.find((entry) => entry.toolName === apiName);
    // Recheck a replacement, removal, or permission change in this tab.
    // The server resolves all grants, even when this list is not loaded.
    return JSON.stringify([
      connector.id,
      connector.status,
      connector.isEnabled,
      tool?.id,
      tool?.permission,
    ]);
  });
  const key =
    marked && enabled && user && apps && agentId && apiName && identifier && messageId
      ? JSON.stringify([
          user,
          workspace,
          agentId,
          apiName,
          identifier,
          messageId,
          toolCallId,
          installation,
        ])
      : undefined;
  const [current, setCurrent] = useState<{ key: string; view: McpAppResult }>();
  useEffect(() => {
    if (!key || !agentId || !apiName || !identifier || !messageId) {
      setCurrent(undefined);
      return;
    }
    let pending: AbortController | undefined;
    const refresh = () => {
      pending?.abort();
      setCurrent(undefined);
      if (document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      void import('@/libs/trpc/client')
        .then(async ({ lambdaClient }) => {
          if (signal.aborted) return;
          const view = await lambdaClient.connector.getLoopAppState.query(
            { agentId, apiName, identifier, messageId, toolCallId },
            { signal },
          );
          if (!signal.aborted && view) setCurrent({ key, view });
        })
        .catch(() => {
          /* A missing or revoked App keeps its ordinary result. */
        });
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [key, agentId, apiName, identifier, messageId, toolCallId]);
  if (!marked) return state;
  return key && current?.key === key ? current.view : undefined;
}
