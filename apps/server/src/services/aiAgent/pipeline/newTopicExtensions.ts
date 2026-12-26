import type { ChatTopicMetadata } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import {
  type ExecAgentExtensionsRequest,
  resolveExecAgentExtensions,
} from '@/business/server/execAgentExtensions';

/**
 * The topic metadata a NEW conversation's deployment parameters
 * (`extensions`) add, or `undefined` when the run carries none. Call before
 * anything of the conversation is written.
 *
 * @throws {TRPCError} `BAD_REQUEST` when the deployment refuses the parameters
 */
export const resolveNewTopicExtensions = async (
  request: Omit<ExecAgentExtensionsRequest, 'extensions'> & {
    extensions?: Record<string, string>;
  },
): Promise<Partial<ChatTopicMetadata> | undefined> => {
  const { extensions } = request;
  if (!extensions || Object.keys(extensions).length === 0) return;

  const { refusal, topicMetadata } = await resolveExecAgentExtensions({ ...request, extensions });
  if (refusal) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal });
  return topicMetadata;
};
