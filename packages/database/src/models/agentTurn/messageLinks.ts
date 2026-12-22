import { createHash } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { messages as m } from '../../schemas/message';
import type { LobeChatDatabase } from '../../type';
import { notTrashed } from '../../utils/softDelete';

export type MessageLink = {
  turnId: string;
  iterationNo: number;
  logicalId: string;
  messageId: string;
};
export function link(
  { turnId, iterationNo, logicalId }: Omit<MessageLink, 'messageId'>,
  events: string[] = [],
) {
  return { turnId, iterationNo, ids: [logicalId, ...events.map((id) => 'event:' + id)] };
}

// One bounded link per visible message. Ordinality preserves the original order
// of multiple late tool notifications consumed by the same model request.
// This carries identifiers only. Read the private receipt under the op's ACL.
const anchor = sql`${m.metadata}->'loopLink'`;
export const messageLinks = new QueryBuilder()
  .select({
    id: m.id,
    messageId: sql<string>`${m.id}`.as('message_id'),
    topicId: m.topicId,
    userId: m.userId,
    logicalId: sql<string>`notification.logical_id`.as('logical_id'),
    position: sql<number>`notification.position::int`.as('position'),
    iterationNo:
      sql<number>`(case when ${anchor}->>'iterationNo' ~ '^[0-9]{1,9}$' then (${anchor}->>'iterationNo')::int end)`.as(
        'iteration_no',
      ),
    turnId: sql<string>`${anchor}->>'turnId'`.as('turn_id'),
  })
  .from(m)
  .innerJoin(
    sql`lateral jsonb_array_elements_text(
 case when jsonb_typeof(${anchor}->'ids')='array' then ${anchor}->'ids' else '[]'::jsonb end
) with ordinality as notification(logical_id,position)`,
    sql`true`,
  )
  .where(and(sql`coalesce(jsonb_exists(${m.metadata},'loopLink'),false)`, notTrashed(m.isDeleted)))
  .as('message_links');

/** The external adapter already wrote the messages in this transaction. Bind
 * only newly created IDs, in one statement, without replacing its metadata. */
export async function bindExternalMessages(
  db: LobeChatDatabase,
  owner: { topicId: string | null; userId: string },
  links: MessageLink[],
) {
  if (!links.length) return;
  const entries = links.map((item) => ({ id: item.messageId, anchor: link(item) }));
  const changed = await db
    .update(m)
    .set({
      metadata: sql`jsonb_set(coalesce(${m.metadata},'{}'::jsonb),'{loopLink}',b.anchor)`,
    })
    .from(sql`jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as b(id text,anchor jsonb)`)
    .where(
      and(
        sql`${m.id}=b.id`,
        eq(m.topicId, owner.topicId!),
        eq(m.userId, owner.userId),
        sql`not coalesce(jsonb_exists(${m.metadata},'loopLink'),false)`,
      ),
    )
    .returning({ id: m.id });
  if (changed.length !== entries.length) throw new Error('External message binding conflict');
}

// The worker action ID is scoped by operation, model attempt and call index.
// Deriving the card PK avoids a JSON scan of all chat messages on approval.
export const toolCardId = (actionId: string) =>
  'msg_' +
  createHash('sha256')
    .update(JSON.stringify(['tool', actionId]))
    .digest('hex')
    .slice(0, 18);
