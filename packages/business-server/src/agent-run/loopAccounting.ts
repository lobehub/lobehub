/** Identity of the durable provider attempt. Timing, pricing and model
 * usage are settled by the existing model runtime hooks. */
export interface LoopAttemptAttribution {
  attemptId: string;
  causeId: string;
  deploymentId: string;
  epoch: number;
  evidenceVersion: number;
  iterationNo: number;
  operationId: string;
  requestKey: string;
  userId: string;
  workspaceId?: string;
}

export const loopAttemptMetadata = (
  _attempt: LoopAttemptAttribution,
): Record<string, unknown> => ({});
