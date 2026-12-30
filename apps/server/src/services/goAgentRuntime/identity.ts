import type { AgentShareVisitorIds } from '@lobechat/types';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { sha256 } from './host/seal';
import { type Scope, scopeKey } from './scope';

export type HostSource = Pick<
  NonNullable<InternalExecAgentParams['turnSource']>,
  'kind' | 'sourceId'
>;

export function hostCommandId(source: HostSource, agentId: string) {
  // A scheduled occurrence belongs to the task, including if a user changes
  // its assignee before a retried scheduler delivery reaches this process.
  const key = source.kind === 'task' ? source.sourceId : JSON.stringify([agentId, source.sourceId]);
  return source.kind + ':' + sha256(key);
}

/** Ends the ID of the turn a command starts, and finds it again. */
export const commandKey = (owner: Scope, commandId: string) =>
  sha256(JSON.stringify([scopeKey(owner), commandId])).slice(0, 32);

/** The same call always starts the same child, however often it is sent. */
export const childKey = (dispatchId: string, index = 0) =>
  sha256(JSON.stringify(['child', dispatchId, index])).slice(0, 32);

/**
 * The rows a request names itself. One that runs from a message that is already there must not take
 * over the names of the first answer to it.
 */
export const namedRows = ({
  clientIds,
  parentMessageId,
  resume,
}: Pick<InternalExecAgentParams, 'clientIds' | 'parentMessageId' | 'resume'>) =>
  resume || parentMessageId ? undefined : clientIds;

/**
 * What tells a request from any other, so that repeating it starts nothing new. Clients released
 * before the Go engine send no command. The message they send names the request as well, along with
 * the agent, because one message can ask several.
 */
export function directCommandId(
  params: Parameters<typeof namedRows>[0] &
    Pick<InternalExecAgentParams, 'commandId' | 'turnSource'>,
  agentId: string,
  visitor?: AgentShareVisitorIds,
) {
  if (params.turnSource) return hostCommandId(params.turnSource, agentId);
  const messageId = namedRows(params)?.userMessageId;
  const commandId =
    params.commandId ??
    (messageId ? 'message:' + sha256(JSON.stringify([agentId, messageId])) : undefined);
  if (visitor && commandId) {
    // Persist a stable key order even when the caller reconstructed the gate.
    const { agentId, shareId, visitorUserId } = visitor;
    return 'share:' + sha256(JSON.stringify([{ agentId, shareId, visitorUserId }, commandId]));
  }
  return commandId;
}
