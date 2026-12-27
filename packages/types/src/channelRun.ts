/**
 * What a Channel dispatcher records about a run on the operation it reserves
 * (`agent_operations.metadata.channelRun`). Only a dispatcher sets
 * `requesterAuthored` to true, so a tool can rely on it where the run's trigger
 * only says "a Channel run".
 */
export interface ChannelRunProvenance {
  /**
   * The requester typed every request the run was reserved to answer: none was
   * written by an Agent, relayed for someone else or brought back as another
   * Agent's answer. A dispatcher that later lets other text join the run sets
   * it back to false.
   */
  requesterAuthored: boolean;
}

export const channelRunMetadata = (run: ChannelRunProvenance) => ({ channelRun: run });

/** `metadata.channelRun` of an operation, or undefined when no dispatcher recorded it. */
export const readChannelRun = (
  metadata: Record<string, unknown> | null | undefined,
): ChannelRunProvenance | undefined => {
  const run = metadata?.channelRun as Partial<ChannelRunProvenance> | undefined;
  return typeof run?.requesterAuthored === 'boolean'
    ? { requesterAuthored: run.requesterAuthored }
    : undefined;
};
