import type { InternalExecAgentParams } from '../aiAgent/types';
import { type Scope, scopeKey, sha256 } from './state';

export type HostSource = NonNullable<InternalExecAgentParams['loopSource']>;

export function hostCommandId(source: HostSource, agentId: string) {
  // A scheduled occurrence belongs to the task, including if a user changes
  // its assignee before a retried scheduler delivery reaches this process.
  const key = source.kind === 'task' ? source.sourceId : JSON.stringify([agentId, source.sourceId]);
  return source.kind + ':' + sha256(key);
}

export function hostTurnId(owner: Scope, commandId: string) {
  return 'op_go_' + sha256(JSON.stringify([scopeKey(owner), owner.userId, commandId])).slice(0, 32);
}
