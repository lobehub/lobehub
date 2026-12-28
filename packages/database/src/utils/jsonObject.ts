import { type SQL, sql, type SQLWrapper } from 'drizzle-orm';

/**
 * The stored object of a jsonb column, or an empty one. `||` puts its two sides into an array
 * unless both are objects, and a column can hold a JSON null or an array.
 */
export const storedObject = (value: SQLWrapper): SQL =>
  sql`case when jsonb_typeof(${value}) = 'object' then ${value} else '{}'::jsonb end`;
