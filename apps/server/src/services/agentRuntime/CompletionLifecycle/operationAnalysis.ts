import debug from 'debug';

import { analyzeOperation, isOperationAnalysisEnabled } from '@/business/server/operationAnalysis';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { OperationAnalysisModel } from '@/database/models/operationAnalysis';
import type { LobeChatDatabase } from '@/database/type';
import { after } from '@/server/utils/scheduleAfterResponse';

const log = debug('lobe-server:completion-lifecycle:operation-analysis');

export interface OperationClassificationTarget {
  agentId?: string;
  db: LobeChatDatabase;
  operationId: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Classifies a settled root operation after the response, through the `@/business` slot.
 *
 * A no-op unless the slot enables it. Runs after the response and swallows its own failures:
 * classification is a reporting side record and must never affect the run.
 */
export const scheduleOperationClassification = (target: OperationClassificationTarget) => {
  if (!isOperationAnalysisEnabled()) return;

  after(async () => {
    try {
      // The completion state is not proof of a root run: external (heterogeneous) completions
      // rebuild it from input and keep only `orchestrationRole`, dropping `isSubAgent` and
      // `parentOperationId`. The operation row keeps the lineage, so a child never passes here.
      const operation = await new AgentOperationModel(
        target.db,
        target.userId,
        target.workspaceId,
      ).findById(target.operationId);
      if (!operation || operation.parentOperationId) return;

      const result = await analyzeOperation({
        db: target.db,
        operationId: target.operationId,
        topicId: target.topicId,
        userId: target.userId,
        workspaceId: target.workspaceId,
      });
      if (!result) return;

      await new OperationAnalysisModel(
        target.db,
        target.userId,
        target.workspaceId,
      ).saveClassification({
        agentId: target.agentId,
        operationId: target.operationId,
        result,
        topicId: target.topicId,
      });
    } catch (error) {
      log('[%s] operation classification failed (non-fatal): %O', target.operationId, error);
    }
  });
};
