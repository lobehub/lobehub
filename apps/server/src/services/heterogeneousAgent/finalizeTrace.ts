import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';

import {
  AgentOperationTotalsModel,
  type OperationTraceTotals,
} from '@/database/models/agentOperationTotals';
import { createDefaultSnapshotStore } from '@/server/services/agentRuntime/snapshotStore';
import { redisService } from '@/server/services/redis';

import {
  type HeteroFinalizeParams,
  HeteroTraceRecorder,
  type HeteroTraceTotals,
  type PreparedHeteroTrace,
} from './HeteroTraceRecorder';

const log = debug('lobe-server:hetero-trace-finalize');

export const createHeteroTraceRecorder = () =>
  new HeteroTraceRecorder(
    createDefaultSnapshotStore(),
    redisService.heteroTraceLog.configured() ? redisService.heteroTraceLog : null,
  );

export const toOperationTotals = (
  totals: HeteroTraceTotals,
  uploaded: boolean,
): OperationTraceTotals => ({
  firstTurnMs: totals.firstTurnMs,
  llmCalls: totals.llmCalls,
  stepCount: totals.stepCount,
  toolCalls: totals.toolCalls,
  totalCost: totals.totalCost,
  totalInputTokens: totals.totalInputTokens,
  totalOutputTokens: totals.totalOutputTokens,
  totalTokens: totals.totalTokens,
  traceS3Key: uploaded ? totals.traceS3Key : null,
});

interface OperationOwner {
  db: LobeChatDatabase;
  operationId: string;
  userId: string;
  workspaceId?: string;
}

export const writePreparedHeteroTrace = async (
  { db, operationId, userId, workspaceId }: OperationOwner,
  prepared: PreparedHeteroTrace,
  { keepSources = false }: { keepSources?: boolean } = {},
): Promise<boolean> => {
  try {
    const uploaded = await (keepSources ? prepared.upload() : prepared.commit());
    return await new AgentOperationTotalsModel(db, userId, workspaceId).backfill(
      operationId,
      toOperationTotals(prepared.totals, uploaded),
    );
  } catch (error) {
    log('[%s] writing the trace totals failed (non-fatal): %O', operationId, error);
    return false;
  }
};

// For the endings of a device run that settle its row without a terminal
// `heteroFinish`: the snapshot is otherwise never written, and the row keeps no
// steps, tokens or cost.
export const settleHeteroTrace = async (
  owner: OperationOwner & {
    keepSources?: boolean;
    params: Omit<HeteroFinalizeParams, 'userId'>;
    recorder?: HeteroTraceRecorder;
  },
): Promise<boolean> => {
  try {
    const recorder = owner.recorder ?? createHeteroTraceRecorder();
    const prepared = await recorder.prepareFinalize(owner.operationId, {
      ...owner.params,
      userId: owner.userId,
    });
    if (!prepared) return false;
    return await writePreparedHeteroTrace(owner, prepared, { keepSources: owner.keepSources });
  } catch (error) {
    log('[%s] settling the trace failed (non-fatal): %O', owner.operationId, error);
    return false;
  }
};
