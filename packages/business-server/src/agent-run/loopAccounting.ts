/** Identity of the durable provider attempt. Timing, pricing and model
 * usage are settled by the existing model runtime hooks. */
export interface LoopAttemptAttribution {
  attemptId: string;
  causeId: string;
  deploymentId: string;
  epoch: number;
  evidenceVersion: number;
  operationId: string;
  requestKey: string;
  runNo: number;
  userId: string;
  workspaceId?: string;
}

export const loopAttemptMetadata = (
  _attempt: LoopAttemptAttribution,
): Record<string, unknown> => ({});
