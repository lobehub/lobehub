import type { GlobalServerConfig } from '@lobechat/types';
import { nanoid } from 'nanoid';

/**
 * Whether this deployment has the new engine. Every engine decision of the
 * client starts here: without it every run, also in a topic that chose Go, is one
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
export { isGoOperation } from '@lobechat/const/operationId';
