import type { InheritedOperationFacts } from '../aiAgent/pipeline/operationParams';

/** The call of another turn that starts a run. */
export type ChildSource = {
  kind: 'child';
  sourceId: string;
  dispatchId: string;
  parentTurn: string;
  /** Facts of the parent a child takes over, by name of what it accepts. */
  inherited?: Omit<InheritedOperationFacts, 'userId' | 'workspaceId'>;
  /** The agent the whole run tree is charged to. */
  rootAgentId?: string;
  /** When a child that still runs is stopped, as epoch milliseconds. */
  stopAtMs?: number;
  /** Ends the ID of the child. Fixed by the call that starts it, however often it is sent. */
  key: string;
};
