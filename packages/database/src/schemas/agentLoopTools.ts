import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { timestamps, timestamptz } from './_helpers';
import { agentLoopActions, type LoopActionStatus } from './agentLoop';

const actionReference = (name: string) =>
  text(name)
    .notNull()
    .references(() => agentLoopActions.id, { onDelete: 'cascade' });

/** Resumable input and remote task state lives in the authorized host. A
 * checkpoint is encrypted and bound to this deployment, action and version.
 * No prompt URL, form answer or remote task handle is a public projection. */
export const agentLoopToolSessions = pgTable(
  'agent_loop_tool_sessions',
  {
    actionId: actionReference('action_id').primaryKey(),
    deploymentId: text('deployment_id').notNull(),
    binding: text('binding').notNull(),
    kind: text('kind').$type<'mcp' | 'code'>().notNull(),
    phase: text('phase')
      .$type<'input' | 'queued' | 'poll' | 'reading' | 'executing' | 'closed'>()
      .notNull(),
    version: integer('version').notNull(),
    round: integer('round').notNull(),
    checkpoint: text('checkpoint'),
    responseDigests: jsonb('response_digests').$type<Record<string, string>>().notNull(),
    nextDue: timestamptz('next_due'),
    deadline: timestamptz('deadline').notNull(),
    ...timestamps,
  },
  (t) => [
    index('agent_loop_tool_due')
      .on(t.deploymentId, t.nextDue)
      .where(sql`${t.nextDue} is not null`),
  ],
);

/** Each code proxy call has an independent admission and decision. A script
 * itself is never replayed to recover a child or obtain a second approval. */
export const agentLoopCodeCalls = pgTable(
  'agent_loop_code_calls',
  {
    id: text('id').primaryKey(),
    parentActionId: actionReference('parent_action_id'),
    position: integer('position').notNull(),
    name: text('name').notNull(),
    definitionVersion: text('definition_version').notNull(),
    argsDigest: text('args_digest').notNull(),
    sealedArguments: text('sealed_arguments').notNull(),
    status: text('status').$type<LoopActionStatus>().notNull(),
    version: integer('version').notNull(),
    decisionDigest: text('decision_digest'),
    resultDigest: text('result_digest'),
    dispatchedAt: timestamptz('dispatched_at'),
    ...timestamps,
  },
  (t) => [uniqueIndex('agent_loop_code_position').on(t.parentActionId, t.position)],
);
