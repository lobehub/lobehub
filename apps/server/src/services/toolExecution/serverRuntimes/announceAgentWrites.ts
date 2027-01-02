import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';

import { emitChange, scopeRecipients } from '@/server/services/realtime';

import type { ToolExecutionResult } from '../types';

/**
 * Wrap the `apis` of a runtime that changes agents outside the agent router (whose mutations
 * announce themselves), so each call that succeeds tells the clients showing an agent to read it
 * again.
 */
export const announceAgentWrites = <TRuntime extends Record<string, unknown>>(
  runtime: TRuntime,
  apis: readonly (keyof TRuntime & string)[],
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
): TRuntime => {
  const wrapped: Record<string, unknown> = { ...runtime };
  for (const api of apis) {
    const call = runtime[api] as (...args: unknown[]) => Promise<ToolExecutionResult>;
    wrapped[api] = async (...args: unknown[]) => {
      const result = await call(...args);
      if (result.success) emitChange(REALTIME_USER_TOPICS.agents, scopeRecipients(scope));
      return result;
    };
  }
  return wrapped as TRuntime;
};
