import type { DeviceAgentRunAccountDefaultRequest } from '@lobechat/business-server/deviceAgentRunCredential';
import type { ChatTopicMetadata } from '@lobechat/types';
import debug from 'debug';

import { resolveDeviceAgentRunAccountDefault } from '@/business/server/deviceAgentRunCredential';
import type { TopicModel } from '@/database/models/topic';

const log = debug('lobe-server:ai-agent-service');

/**
 * The deployment-supplied account a topic's run on `deviceId` uses
 * (`ChatTopicMetadata.heteroRunAccount`). A topic that has not chosen one for
 * this device takes the agent's default there, and records it so the topic
 * keeps that account when the default later changes. `undefined` = the
 * device's own login, and for every run the deployment supplies no account to.
 *
 * The choice is read under the topic's row lock, not from the topic as the run
 * was prepared: a switch made meanwhile (say, while the device woke up) is the
 * one this run takes.
 *
 * Never rejects: a failed lookup or record only loses the account choice, and
 * the run goes out on the device's own login as it did before.
 */
export const resolveTopicRunAccount = async (params: {
  request: DeviceAgentRunAccountDefaultRequest;
  /** Test seam for the deployment default. */
  resolveDefault?: typeof resolveDeviceAgentRunAccountDefault;
  topicId: string;
  topicModel: Pick<TopicModel, 'updateMetadata'>;
}): Promise<string | undefined> => {
  const { request, topicId, topicModel } = params;
  try {
    const fallback = await (params.resolveDefault ?? resolveDeviceAgentRunAccountDefault)(request);
    if (fallback === undefined) return;

    const locked: { choice?: ChatTopicMetadata['heteroRunAccount'] } = {};
    await topicModel.updateMetadata(
      topicId,
      { heteroRunAccount: { accountId: fallback, deviceId: request.deviceId } },
      {
        onlyIf: (metadata) => {
          locked.choice = metadata?.heteroRunAccount;
          return locked.choice?.deviceId !== request.deviceId;
        },
      },
    );
    const chosen =
      locked.choice?.deviceId === request.deviceId ? locked.choice.accountId : fallback;
    return chosen ?? undefined;
  } catch (error) {
    log('execAgent: run account default failed: %O', error);
    return;
  }
};
