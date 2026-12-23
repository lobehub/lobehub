export interface NotifyLoopApprovalsParams {
  /** Calls that started to wait together; one notification covers them all. */
  approvals: { apiName: string; batchId: string; identifier: string }[];
  operationId: string;
  /** Owner of the operation, who is the one to decide. */
  userId: string;
  workspaceId?: string;
}

/**
 * Tell the owner that a go-v1 turn waits for a decision. The approval rows are
 * committed before this runs, and their cards can only be answered inside the
 * conversation, so the notification leads there instead of to a Review page.
 * Cloud overrides this module; OSS has no notification channel.
 */
export async function notifyLoopApprovals(_params: NotifyLoopApprovalsParams): Promise<void> {}
