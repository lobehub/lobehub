import type { LoopExternalUsage, LoopHandoff } from '@lobechat/types';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz } from './_helpers';

// Keep this expression identical in the partial index and every due scan.
// A large trace cleanup backlog must not precede an interactive wake.
export const dueQueue = (event: { kind: SQLWrapper; handoff: SQLWrapper }) =>
  sql<string>`(case
    when ${event.kind}='admission' and ${event.handoff}->>'phase'='bound' then 'bound'
    when ${event.kind} in ('session','admission','archive','published','purge','repair','external-usage','signal') then ${event.kind}
    else 'delivery' end)`;

/** Scheduled effects are admitted with their source change, then delivered at least once. */
export const agentLoopOutbox = pgTable(
  'agent_loop_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // An accepted obligation must survive ON DELETE CASCADE on its source.
    turnId: text('turn_id').notNull(),
    deploymentId: text('deployment_id').notNull(),
    eventId: text('event_id').notNull(),
    kind: text('kind')
      .$type<
        | 'start'
        | 'stop'
        | 'command'
        | 'receipt'
        | 'resume'
        | 'final'
        | 'expire'
        | 'child-start'
        | 'child-complete'
        | 'child-cancel'
        | 'cancel-children'
        | 'legacy-queue'
        | 'external-usage'
        | 'settle'
        | 'hook'
        | 'signal'
        | 'followUp'
        | 'watch'
        | 'archive'
        | 'published'
        | 'session'
        | 'deadline'
        | 'admission'
        | 'control'
        | 'snapshot'
        | 'repair'
        | 'purge'
      >()
      .notNull(),
    generation: integer('generation').notNull(),
    acceptedSeq: integer('accepted_seq').notNull(),
    externalUsage: jsonb('external_usage').$type<LoopExternalUsage>(),
    handoff: jsonb('handoff').$type<LoopHandoff>(),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamptz('next_at').notNull().defaultNow(),
    ackAt: timestamptz('ack_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_outbox_event').on(t.deploymentId, t.eventId),
    index('agent_loop_outbox_retire')
      .on(t.deploymentId, t.ackAt)
      .where(sql`${t.ackAt} is not null`),
    index('agent_loop_outbox_turn').on(t.turnId),
    index('agent_loop_outbox_publication')
      .on(t.deploymentId, t.ackAt)
      .where(sql`${t.kind} = 'published' and ${t.ackAt} is not null`),
    index('agent_loop_outbox_due')
      .on(t.deploymentId, dueQueue(t), t.nextAt, t.id)
      .where(sql`${t.ackAt} is null`),
  ],
);

export type { LoopActionStatus } from '@lobechat/types';
