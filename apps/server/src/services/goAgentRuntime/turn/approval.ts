import { create, fromJsonString, toJsonString } from '@bufbuild/protobuf';
import { type Approval, ApprovalSchema } from '@lobechat/proto/agent-runtime/input';
import type { UserInterventionConfig, UserToolConfig } from '@lobechat/types';

import { UserModel } from '@/database/models/user';
import { mergeContinuationUserInterventionConfig } from '@/server/routers/lambda/aiAgent/continuationInterventionConfig';
import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import type { HostOperation } from '../host/operation';
import type { TurnServices } from './services';

/** Longer than a call waits for its decision. */
const keepMs = 7 * 24 * 60 * 60_000;
const key = (turnId: string): HostKey => `approval:${turnId}`;

/** Called when a turn parks. The row of a turn does not say under which settings it runs. */
export async function keepApproval(store: HostStore, turnId: string, approval?: Approval) {
  if (approval) await store.set(key(turnId), toJsonString(ApprovalSchema, approval), keepMs);
}

const keptApproval = async (store: HostStore, turnId: string) => {
  const kept = await store.get(key(turnId));
  return kept === null ? undefined : fromJsonString(ApprovalSchema, kept);
};

/** The same settings as a run of the previous engine takes them. */
export const interventionConfigOf = ({
  allowList,
  mode,
  unattended,
}: Approval): UserInterventionConfig => ({
  allowList,
  approvalMode: mode as UserInterventionConfig['approvalMode'],
  unattended: unattended || undefined,
});

/** The settings for the later calls of a turn that goes on with `config`. */
export async function approvalFor(
  { stores }: Pick<TurnServices, 'stores'>,
  operation: HostOperation,
  config: UserInterventionConfig,
): Promise<Approval> {
  const kept = await keptApproval(stores.storeOf(operation), operation.id);
  return create(ApprovalSchema, {
    allowList: config.allowList,
    blacklistJson: kept?.blacklistJson,
    mode: config.approvalMode,
    unattended: config.unattended,
  });
}

/**
 * The same for a decision made on a card. An owner may have changed the settings
 * there, which are stored by now. A visitor cannot.
 */
export async function approvalAfterReview(
  { db, stores }: Pick<TurnServices, 'db' | 'stores'>,
  operation: HostOperation,
  visitor: boolean,
): Promise<Approval> {
  const { id, userId } = operation;
  const [kept, settings] = await Promise.all([
    keptApproval(stores.storeOf(operation), id),
    visitor
      ? undefined
      : new UserModel(db, userId).getUserSettings().catch((error) => {
          turnLog.error('Cannot read the approval settings', { error, operationId: id });
          return undefined;
        }),
  ]);
  const inherited = kept && interventionConfigOf(kept);
  const config = visitor
    ? (inherited ?? { approvalMode: 'manual' as const })
    : mergeContinuationUserInterventionConfig({
        inherited,
        persisted: (settings?.tool as UserToolConfig | undefined)?.humanIntervention,
      });
  return approvalFor({ stores }, operation, config);
}
