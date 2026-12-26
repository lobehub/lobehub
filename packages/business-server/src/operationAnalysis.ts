import type { LobeChatDatabase } from '@lobechat/database';
import type { OperationClassificationResult } from '@lobechat/types';

export interface AnalyzeOperationParams {
  db: LobeChatDatabase;
  /** The settled root operation to classify. */
  operationId: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

/** Whether settled operations are classified at all. */
export const isOperationAnalysisEnabled = () => false;

/**
 * Classifies one settled operation with the topic analysis vocabulary.
 * Returns `null` when there is nothing to record for this operation.
 */
export const analyzeOperation = async (
  _params: AnalyzeOperationParams,
): Promise<OperationClassificationResult | null> => null;
