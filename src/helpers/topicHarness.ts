import type { AgentHarness, GlobalServerConfig } from '@lobechat/types';
import { nanoid } from 'nanoid';

/**
 * Whether this deployment has the new engine. Every engine decision of the
 * client starts here: without it every run, also in a topic bound to Go, is one
 * of the previous engine. The server sends the address only when the engine is
 * completely deployed, and an older server does not know the field.
 */
export const hasGoEngine = (
  config: Pick<GlobalServerConfig, 'goAgentGatewayUrl'> | undefined,
): boolean => !!config?.goAgentGatewayUrl;

/**
 * What a start request says so that the server may answer it with Go: that this
 * client can follow such a run, and an id that makes a repeated request the same one.
 */
export const goCommand = (
  config: Parameters<typeof hasGoEngine>[0],
  commandId: string | undefined,
) =>
  hasGoEngine(config)
    ? { clientCapabilities: ['go-v1' as const], commandId: commandId ?? nanoid() }
    : undefined;

/** Runs of Go name themselves. A topic can still hold some after the engine is gone. */
export const isGoOperation = (operationId: string | null | undefined): boolean =>
  !!operationId?.startsWith('op_go_');

/**
 * Existing topics never inherit a later change to the agent's default. That default can be saved
 * where the new engine is not deployed: a new topic starts on the previous one there.
 */
export const routesThroughGo = (
  config: Parameters<typeof hasGoEngine>[0],
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
  newTopicHarness?: AgentHarness,
): boolean => hasGoEngine(config) && (topicId ? harness : newTopicHarness) === 'go-v1';
