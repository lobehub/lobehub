import { z } from 'zod';

import type { InheritedOperationFacts } from '../aiAgent/pipeline/operationParams';

/** A private host link, never part of the user-supplied run context. */
export const childLinkSchema = z.object({
  actionId: z.string().min(1),
  background: z.boolean(),
  depth: z.number().int().positive().max(8),
  dispatchId: z.string().min(1),
  virtual: z.boolean(),
  parentTurn: z.string().min(1),
});

export type ChildLink = z.infer<typeof childLinkSchema>;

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
  /** Fixed by the call that starts the child, however often it is sent. */
  turnId: string;
};
