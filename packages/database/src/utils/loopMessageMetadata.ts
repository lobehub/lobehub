import { type SQL, sql } from 'drizzle-orm';

/** Conversation receipts and control state belong to the host. A public
 * message write, history import, or copy cannot mint a reference to a live
 * operation, replace a newer decision or acknowledge an unseen delivery. */
export const loopMessageFields = [
  'loopAck',
  'loopAction',
  'loopDecision',
  'loopFollowUps',
  'loopHistoryRev',
  'loopLink',
  'loopNotifications',
  'loopRoute',
  'loopTiming',
] as const;

export const withoutLoopFields = <T extends object>(metadata: T) => {
  const result = { ...metadata };
  for (const key of loopMessageFields) Reflect.deleteProperty(result, key);
  return result;
};

// Keep the database's current private fields even when a host save races a
// public update that merged against an earlier version of this row.
export const preserveLoopFields = (current: SQL, merged: object) =>
  sql`${JSON.stringify(withoutLoopFields(merged))}::jsonb || coalesce(
    (select jsonb_object_agg(e.key,e.value) from jsonb_each(${current}) as e
      where e.key = any(${loopFieldNames})), '{}'::jsonb)`;

export const loopFieldNames = sql`array[${sql.join(
  loopMessageFields.map((key) => sql`${key}`),
  sql`,`,
)}]::text[]`;
