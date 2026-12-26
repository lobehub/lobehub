import type { PlatformAgentDefinition, PlatformAgentSummary } from '@lobechat/types';

export type { PlatformAgentDefinition, PlatformAgentSummary } from '@lobechat/types';

/**
 * The current definition of platform agent `id`, or `undefined` when the
 * deployment has no such agent (never published, disabled or removed). Called
 * on every read of an agent whose slug is `platform:<id>`, so implementations
 * should cache. The open-source build has no platform agents.
 */
export const getPlatformAgentDefinition = async (
  _id: string,
): Promise<PlatformAgentDefinition | undefined> => undefined;

/** The platform agents a user can add. The open-source build has none. */
export const listPlatformAgents = async (): Promise<PlatformAgentSummary[]> => [];
