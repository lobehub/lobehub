import type { ExecAgentResult } from '@lobechat/types';
import debug from 'debug';

import { onAgentInboxRunQueued } from '@/business/server/agentInboxQueued';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import {
  EXTERNAL_INBOX_METADATA_KEY,
  type ExternalInboxEntry,
} from '@/server/services/agentInbox/entry';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { HeteroDispatchDeps, HeteroRun } from './types';
import { failHeteroDispatch } from './utils';

const log = debug('lobe-server:ai-agent-service');

/**
 * A hosted External Agent (`delivery: 'inbox'`) runs on its own platform: there is no machine of
 * ours to send the run to. The run stays `running` with its prompt on the operation row
 * (`metadata.externalInbox`) until the agent takes it with its inbox key and posts the reply
 * (`AgentInboxService`), which settles it the way a device run's `lh notify --done` does.
 *
 * Returns the terminal error result when the run cannot be queued, `undefined` once it is.
 */
export const queueToExternalInbox = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: {
    /** The run answers a Channel message. */
    channel?: boolean;
    heteroType: string;
    persistOperationMetadata: () => Promise<void>;
    prompt: string;
    topicStartOwnerOperationId?: string;
  },
): Promise<ExecAgentResult | undefined> => {
  const { channel, heteroType, persistOperationMetadata, prompt, topicStartOwnerOperationId } =
    params;
  const { agentId, assistantMessageId, operationId, topicId } = run;

  await persistOperationMetadata();
  // The reply lands on this placeholder (`agentNotify`). Mark it as the run's own, as a device
  // run's messages are, so whatever reads the run's turns by `metadata.operationId` finds it.
  await deps.messageModel
    .updateMetadata(assistantMessageId, { operationId })
    .catch((error) => log('execAgent: failed to mark the inbox run placeholder: %O', error));
  await createStreamEventManager()
    .publishAgentRuntimeInit(operationId, {
      agentId,
      assistantMessageId,
      heteroType,
      mirrorToOperationId: topicStartOwnerOperationId,
      topicId,
      userId: deps.userId,
    })
    .catch((err) => log('execAgent: failed to init stream for inbox run: %O', err));

  const entry: ExternalInboxEntry = {
    channel: !!channel,
    prompt,
    queuedAt: new Date().toISOString(),
    state: 'pending',
  };
  const queued = await new AgentOperationModel(deps.db, deps.userId, deps.workspaceId)
    .mergeMetadata(operationId, { [EXTERNAL_INBOX_METADATA_KEY]: entry })
    .catch((error) => {
      log('execAgent: failed to queue the inbox run: %O', error);
      return false;
    });
  if (!queued) {
    return failHeteroDispatch(
      deps,
      run,
      {
        detail: 'The run could not be queued for this hosted agent.',
        message: 'Agent inbox unavailable',
      },
      { error: 'Agent inbox unavailable', message: 'Hosted external agent queue failed' },
    );
  }

  // Let the deployment tell the agent's platform there is work, after the response. Unscoped: a
  // wake may retry for seconds and must not hold a step's settlement flush.
  afterUnscoped(() =>
    onAgentInboxRunQueued({
      agentId,
      channel: !!channel,
      queuedAt: entry.queuedAt,
      runId: operationId,
    }),
  );

  return undefined;
};
