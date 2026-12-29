import { GatewayMuxClient, GO_LLM_RELAY_CAPABILITY } from '@lobechat/agent-gateway-client';
import type { AgentHarness } from '@lobechat/types';

import { getLlmRelayClientId } from '@/services/llmRelay/clientId';
import { shareChatService } from '@/services/shareChat';

export interface GatewayMuxIdentity {
  /**
   * Present on the agent-share visitor surface. The visitor's socket is
   * authenticated with a share-scoped user token, so it must not be shared
   * with the owner-scoped socket of the same page.
   */
  agentShareId?: string;
  /** Isolate credentials even when a reverse proxy fronts both engines. */
  engine?: AgentHarness;
  /** Gateway URL base (e.g. https://agent-gateway.lobehub.com). */
  gatewayUrl: string;
  /** Workspace observers receive a ticket restricted to this operation. */
  observedOperationId?: string;
  /** Where to ask for an observer's ticket. The ticket of an owner covers every workspace. */
  workspaceId?: string | null;
}

const registry = new Map<string, GatewayMuxClient>();

/**
 * Identities whose mux gave up on protocol v2 (`/v2/ws` missing, the token
 * endpoint absent, the hub refusing the token). Page-scoped on purpose: a
 * reload retries v2, so a transient outage does not pin the tab to v1 for the
 * rest of the session, while a deployment that genuinely has no v2 only pays
 * the dial budget once per page.
 */
const unavailableIdentities = new Set<string>();

const identityKey = ({
  agentShareId,
  engine = 'legacy',
  gatewayUrl,
  observedOperationId,
  workspaceId,
}: GatewayMuxIdentity): string =>
  JSON.stringify([engine, gatewayUrl, agentShareId, observedOperationId, workspaceId]);

/**
 * `getToken` is invoked before EVERY dial (initial connect, backoff retry,
 * 4401 refresh), so the mux never needs the v1 `auth_expired` → `updateToken`
 * round trip. Owners mint a user-level token; share visitors mint one scoped
 * to the share.
 */
const buildGetToken =
  ({
    agentShareId,
    engine,
    observedOperationId,
    workspaceId,
    gatewayUrl,
  }: GatewayMuxIdentity): (() => Promise<string>) =>
  async () => {
    if (agentShareId) {
      if (engine === 'go-v1') {
        if (!observedOperationId) throw new Error('Missing visitor operation');
        const ticket = await shareChatService.issueGatewayUserToken(
          agentShareId,
          observedOperationId,
        );
        if (!ticket.gatewayUrl || ticket.gatewayUrl !== gatewayUrl)
          throw new Error('Visitor gateway changed');
        return ticket.token;
      }
      return (await shareChatService.issueGatewayUserToken(agentShareId)).token;
    }
    // Lazy: aiAgent pulls in the model catalog and the relay.
    const { aiAgentService } = await import('@/services/aiAgent');
    if (engine !== 'go-v1') return (await aiAgentService.issueGatewayUserToken()).token;
    const ticket = await aiAgentService.issueGatewayUserToken(
      engine,
      observedOperationId,
      workspaceId,
    );
    // A rolled-back host may ignore the engine selector and mint a legacy user JWT.
    // Never send that credential, or a reissued ticket, to a stale gateway address.
    if (ticket.engine !== 'go-v1' || !ticket.gatewayUrl || ticket.gatewayUrl !== gatewayUrl) {
      throw new Error('Gateway changed');
    }
    return ticket.token;
  };

/**
 * A mux is shared by operations on one engine, gateway and identity. It stays
 * up for the lifecycle notices of runs started elsewhere, except on Go with a
 * ticket for one operation: that socket carries no notices, so it closes after
 * its last subscription leaves.
 */
export const getGatewayMux = (identity: GatewayMuxIdentity): GatewayMuxClient => {
  const key = identityKey(identity);
  let mux = registry.get(key);
  if (!mux) {
    mux = new GatewayMuxClient({
      // The owner socket uses the id this tab declares as its LLM executor,
      // so the hub can hand `llm_execute` to the tab that started the run.
      ...(!identity.agentShareId && { clientId: getLlmRelayClientId() }),
      // The first clients on Go ignored `llm_execute`, so the hub hands it only to one that says so.
      ...(identity.engine === 'go-v1' &&
        !identity.observedOperationId && { capabilities: [GO_LLM_RELAY_CAPABILITY] }),
      gatewayUrl: identity.gatewayUrl,
      getToken: buildGetToken(identity),
      keepAlive: identity.engine !== 'go-v1' || !identity.observedOperationId,
    });
    registry.set(key, mux);
  }
  return mux;
};

/**
 * Whether protocol v2 has already failed for this identity on this page, in
 * which case the caller must use the v1 per-operation socket instead.
 */
export const isGatewayMuxUnavailable = (identity: GatewayMuxIdentity): boolean =>
  unavailableIdentities.has(identityKey(identity));

/**
 * Record that protocol v2 does not work for this identity, and forget the dead
 * mux so a later `getGatewayMux` never hands out a client that will not dial
 * again. Called by the transport when the mux reports itself `unavailable`.
 */
export const markGatewayMuxUnavailable = (identity: GatewayMuxIdentity): void => {
  const key = identityKey(identity);
  unavailableIdentities.add(key);
  registry.delete(key);
};

/**
 * Tear down every mux (they hold window listeners and the lifecycle → store
 * feed) and forget them. Called when the user-data context resets
 * (`stores.reset()`, e.g. the desktop app switching or disconnecting its
 * remote server) so a socket authenticated for the previous identity never
 * outlives it or keeps writing into the reset chat store; also a test seam.
 */
export const resetGatewayMuxRegistry = (): void => {
  for (const mux of registry.values()) mux.disconnect();
  registry.clear();
  // A new user-data context is a new deployment as far as this page knows
  // (the desktop app switching remote servers), so the v2 verdict starts over.
  unavailableIdentities.clear();
  for (const listener of resetListeners) listener();
};

const resetListeners = new Set<() => void>();

/**
 * Hear `resetGatewayMuxRegistry`, so a long-lived holder of a mux (the realtime hub) drops the
 * disconnected client and attaches to the new one instead of falling back to polling for good.
 */
export const onGatewayMuxRegistryReset = (listener: () => void): (() => void) => {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
};
