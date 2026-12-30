import type { TrashResourceType } from '@lobechat/types';

import { businessTrashHandlers } from '@/business/server/trash-handlers';

import { agentHandler } from './agent';
import { dashboardHandler } from './dashboard';
import { messageHandler } from './message';
import { taskHandler } from './task';
import { topicHandler } from './topic';
import type { TrashHandler } from './types';
import { widgetHandler } from './widget';

/**
 * One handler per trashable kind. `Partial` on purpose: `TrashResourceType`
 * already names the kinds this feature will cover, and they are wired in one
 * at a time (see the phasing table in
 * docs/development/soft-delete-recycle-bin-design.md). Nothing can register a
 * registry row for a kind with no handler, since registration happens inside
 * the handler itself.
 */
export const TRASH_HANDLERS: Partial<Record<TrashResourceType, TrashHandler>> = {
  agent: agentHandler,
  message: messageHandler,
  dashboard: dashboardHandler,
  task: taskHandler,
  topic: topicHandler,
  widget: widgetHandler,
  ...businessTrashHandlers,
};

/**
 * A registry row whose kind has no handler can only come from a newer version
 * of the app writing rows this one does not understand — surface it instead of
 * silently skipping the row and leaving it in the bin forever.
 */
export const resolveTrashHandler = (resourceType: TrashResourceType): TrashHandler => {
  const handler = TRASH_HANDLERS[resourceType];
  if (!handler) throw new Error(`No recycle-bin handler for resource type "${resourceType}"`);
  return handler;
};

/**
 * Kinds this server can restore and purge. Read on every call, so handlers
 * merged into `TRASH_HANDLERS` later are included. The bin lists, counts and
 * purges only these; rows of any other kind stay in the registry untouched.
 */
export const handledTrashTypes = (): TrashResourceType[] =>
  Object.keys(TRASH_HANDLERS) as TrashResourceType[];

export const hasTrashHandler = (resourceType: TrashResourceType): boolean =>
  !!TRASH_HANDLERS[resourceType];

export { softDeleteAgent } from './agent';
export { softDeleteMessages } from './message';
export { softDeleteTasks, type TaskTrashTarget } from './task';
export { topicCascades } from './topic';
export * from './types';
