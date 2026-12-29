import type { AgentShareVisitorIds } from '@lobechat/types';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { sha256 } from './host/seal';
import { type Scope, scopeKey } from './scope';

export type HostSource = Pick<
  NonNullable<InternalExecAgentParams['loopSource']>,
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

export function directCommandId(
  params: Pick<InternalExecAgentParams, 'loopSource' | 'commandId'>,
  agentId: string,
  visitor?: AgentShareVisitorIds,
) {
  if (params.loopSource) return hostCommandId(params.loopSource, agentId);
  if (visitor && params.commandId) {
    // Persist a stable key order even when the caller reconstructed the gate.
    const { agentId, shareId, visitorUserId } = visitor;
    return (
      'share:' + sha256(JSON.stringify([{ agentId, shareId, visitorUserId }, params.commandId]))
    );
  }
  return params.commandId;
}
