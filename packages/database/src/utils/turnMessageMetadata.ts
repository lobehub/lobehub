import { type SQL, sql } from 'drizzle-orm';

/** Conversation receipts and control state belong to the host. A public
 * message write, history import, or copy cannot mint a reference to a live
 * operation, replace a newer decision or acknowledge an unseen delivery. */
export const turnMessageFields = ['turnAction', 'turnLink', 'turnRoute'] as const;

export const withoutTurnFields = <T extends object>(metadata: T) => {
  const result = { ...metadata };
  for (const key of turnMessageFields) Reflect.deleteProperty(result, key);
  return result;
};

// Keep the database's current private fields even when a host save races a
// public update that merged against an earlier version of this row.
export const preserveTurnFields = (current: SQL, merged: object) =>
  sql`${JSON.stringify(withoutTurnFields(merged))}::jsonb || coalesce(
    (select jsonb_object_agg(e.key,e.value)
      from jsonb_each(case when jsonb_typeof(${current})='object' then ${current} end) as e
      where e.key = any(${turnFieldNames})), '{}'::jsonb)`;

export const turnFieldNames = sql`array[${sql.join(
  turnMessageFields.map((key) => sql`${key}`),
  sql`,`,
)}]::text[]`;
