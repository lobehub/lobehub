import type { LobeChatDatabase } from '@lobechat/database';
import {
  RUN_ACCOUNT_METADATA_KEY,
  type RunAccountRecord,
  type RunAccountSkip,
  type RunAccountSkipReason,
} from '@lobechat/types';
import debug from 'debug';

import type { AccountPoolAssignment } from '@/business/server/accountPool';
import { AgentOperationModel } from '@/database/models/agentOperation';
import type { DeviceRunPlan } from '@/server/services/agentQuota';

const log = debug('lobe-server:ai-agent-service');

export interface RunAccountPlanAccount {
  applied: boolean;
  issue?: RunAccountSkipReason;
  providerAccountId?: string;
  purchaseId: string;
}

export interface RunAccountInput {
  deviceId?: string;
  devicePlan?: DeviceRunPlan | null;
  plan?: RunAccountPlanAccount;
  poolAssignment?: AccountPoolAssignment;
  sandbox?: boolean;
  scheduledAt: Date;
}

export const buildRunAccountRecord = (input: RunAccountInput): RunAccountRecord => {
  const { devicePlan, plan, poolAssignment } = input;
  const base = {
    ...(input.deviceId && { deviceId: input.deviceId }),
    scheduledAt: input.scheduledAt.toISOString(),
  };
  if (input.sandbox) return { scheduledAt: base.scheduledAt, source: 'sandbox' };

  if (poolAssignment) {
    const { headroom, skipped } = poolAssignment;
    return {
      ...base,
      accountId: poolAssignment.accountId,
      deviceId: poolAssignment.deviceId,
      ...(headroom && { headroom }),
      poolId: poolAssignment.poolId,
      ...(skipped?.length && { skipped }),
      source: 'pool',
      ...(poolAssignment.wake && { woke: true }),
    };
  }

  if (plan?.applied)
    return {
      ...base,
      ...(plan.providerAccountId && { accountId: plan.providerAccountId }),
      purchaseId: plan.purchaseId,
      source: 'plan',
    };

  const skipped: RunAccountSkip[] = [
    ...(plan ? [{ purchaseId: plan.purchaseId, reason: plan.issue ?? 'inactive' }] : []),
    ...(devicePlan?.skipped ?? []),
  ];
  const withSkipped = { ...base, ...(skipped.length > 0 && { skipped }) };
  const routing = devicePlan?.routing;

  if (routing?.mode === 'pinned')
    return {
      ...withSkipped,
      accountId: devicePlan!.accountIds[0],
      ...(devicePlan!.headroom && { headroom: devicePlan!.headroom }),
      source: 'device-choice',
    };
  if (routing?.mode === 'balanced')
    return { ...withSkipped, candidates: devicePlan!.accountIds, source: 'auto' };

  return { ...withSkipped, source: 'device-login' };
};

export const recordRunAccount = async (
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  operationId: string,
  record: RunAccountRecord,
): Promise<void> => {
  try {
    await new AgentOperationModel(scope.db, scope.userId, scope.workspaceId).mergeMetadata(
      operationId,
      { [RUN_ACCOUNT_METADATA_KEY]: record },
    );
  } catch (error) {
    log('recordRunAccount: op=%s failed: %O', operationId, error);
  }
};
