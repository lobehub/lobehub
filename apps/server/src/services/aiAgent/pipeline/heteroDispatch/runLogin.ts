import { claudeCodeAgentEnvPicksLogin } from '@lobechat/heterogeneous-agents/quota';
import { DEVICE_LOGIN_RUN_ACCOUNT_ID } from '@lobechat/types';
import debug from 'debug';

import { describeDeviceAgentRunAccount } from '@/business/server/deviceAgentRunAccountDescription';
import { resolveDeviceAgentRunCredential } from '@/business/server/deviceAgentRunCredential';
import type { TopicModel } from '@/database/models/topic';
import { AgentQuotaService } from '@/server/services/agentQuota';

import { resolveTopicRunAccount } from './runAccount';
import type { RunAccountPlanAccount } from './runAccountRecord';
import type { HeteroDispatchDeps, HeteroDispatchInput } from './types';

const log = debug('lobe-server:ai-agent-service');

/**
 * The Claude Code account the agent's Manage-accounts choice routes this run
 * to. The device maps it to one of its own logins: without it the device
 * always spawned on its default login, whatever account the user picked.
 * An agent whose env picks its own login, or the quota service failing, means
 * no routing — the run must not be blocked by account bookkeeping.
 */
export const resolveClaudeAccountPlan = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'userId' | 'workspaceId'>,
  params: {
    agentId: string;
    /** Gateway id of the device the run is dispatched to. */
    deviceId: string;
    heteroType: string;
    heterogeneousProvider?: HeteroDispatchInput['heterogeneousProvider'];
  },
) => {
  if (params.heteroType !== 'claude-code') return;
  if (claudeCodeAgentEnvPicksLogin(params.heterogeneousProvider?.env)) return;

  try {
    const quota = new AgentQuotaService(deps.db, deps.userId, deps.workspaceId);
    // The device's own account choice wins; an agent-wide pin made on another
    // machine must not block this one.
    const plan = await quota.planDeviceRun(params.agentId, {
      deviceId: await quota.resolveDeviceRowId(params.deviceId),
      provider: 'claude-code',
    });
    return plan ?? undefined;
  } catch (err) {
    log('execAgent: Claude Code account routing failed: %O', err);
    return;
  }
};

export const describePlanAccount = async (
  scope: { userId: string; workspaceId?: string },
  purchaseId: string | undefined,
  applied: boolean,
): Promise<RunAccountPlanAccount | undefined> => {
  if (!purchaseId) return;
  try {
    const description = await describeDeviceAgentRunAccount({
      ...scope,
      accountId: purchaseId,
    });
    return {
      applied,
      ...(description?.issue && { issue: description.issue }),
      ...(description?.providerAccountId && {
        providerAccountId: description.providerAccountId,
      }),
      purchaseId,
    };
  } catch (error) {
    log('execAgent: describe run account failed: %O', error);
    return { applied, purchaseId };
  }
};

/**
 * The account the deployment supplies for this run and the credential that
 * goes with it. A rejection must fail the run: it was meant for that account.
 */
export const resolveSuppliedAccount = async (
  topicModel: Pick<TopicModel, 'updateMetadata'>,
  {
    operationId,
    topicId,
    ...request
  }: {
    agentId: string;
    agentType: string;
    deviceId: string;
    operationId: string;
    topicId: string;
    userId: string;
    workspaceId?: string;
  },
) => {
  const accountId = await resolveTopicRunAccount({ request, topicId, topicModel });
  const credential = await resolveDeviceAgentRunCredential({
    ...request,
    ...(accountId ? { accountId } : {}),
    operationId,
  });
  // An explicit choice of the device's own login names no plan to describe or skip.
  const purchaseId = accountId === DEVICE_LOGIN_RUN_ACCOUNT_ID ? undefined : accountId;
  return { credential, purchaseId };
};
