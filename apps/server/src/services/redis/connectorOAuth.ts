import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('integrations');

/** As long as the flow's own state lives: the window asks right after the callback. */
const COMPLETION_TTL_SECONDS = 600;

export interface ConnectorOAuthCompletion {
  connectorId: string;
  linkId: string;
  lobeUserId: string;
  outcome: 'created' | 'reauthorized' | 'matchedExisting';
  workspaceId?: string;
}

/** As long as an MCP connector's authorization state: interactive, but not instant. */
const COMPOSIO_FLOW_TTL_SECONDS = 600;

/** An authorization of one more (or an existing) account of a Composio connector. */
export interface ComposioAccountFlow {
  authConfigId: string;
  /** The account Composio opened for this authorization, not connected yet. */
  connectedAccountId: string;
  connectorId: string;
  linkTarget: { kind: 'new' } | { kind: 'existing'; linkId: string };
  lobeUserId: string;
  /** Composio's hosted sign-in page: a live capability, so only the flow's window gets it. */
  redirectUrl: string;
  workspaceId?: string;
}

export const connectorOAuth = {
  /** Throws without Redis: an authorization that cannot be finished must not start. */
  async saveComposioFlow(flowId: string, flow: ComposioAccountFlow): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new Error('Redis is required to connect another Composio account');
    await redis.set(RedisKeys.integrations.composioAccountFlow(flowId), JSON.stringify(flow), {
      ex: COMPOSIO_FLOW_TTL_SECONDS,
    });
  },

  async readComposioFlow(flowId: string): Promise<ComposioAccountFlow | null> {
    const redis = await getClient();
    const raw = await redis?.get(RedisKeys.integrations.composioAccountFlow(flowId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ComposioAccountFlow;
    } catch {
      return null;
    }
  },

  /** `true` for the one caller that ended the flow. */
  async deleteComposioFlow(flowId: string): Promise<boolean> {
    const redis = await getClient();
    return !!(await redis?.del(RedisKeys.integrations.composioAccountFlow(flowId)));
  },

  /**
   * Record how a connector OAuth flow ended, so the window that started it can
   * read the outcome when the callback's message never reaches it (the native
   * IPC only reports success; a severed `window.opener` reports nothing).
   * `false` without Redis.
   */
  async saveCompletion(flowId: string, completion: ConnectorOAuthCompletion): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return false;

    await redis.set(
      RedisKeys.integrations.connectorOAuthCompletion(flowId),
      JSON.stringify(completion),
      { ex: COMPLETION_TTL_SECONDS },
    );
    return true;
  },

  /** The recorded end of a flow; `null` when none was recorded, it expired, or without Redis. */
  async readCompletion(flowId: string): Promise<ConnectorOAuthCompletion | null> {
    const redis = await getClient();
    if (!redis) return null;

    const raw = await redis.get(RedisKeys.integrations.connectorOAuthCompletion(flowId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ConnectorOAuthCompletion;
    } catch {
      return null;
    }
  },
};
