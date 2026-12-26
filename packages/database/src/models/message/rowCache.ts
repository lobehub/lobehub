import type { AnyColumn, SQL } from 'drizzle-orm';
import { Column, is, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '../../schemas';

/** A row's body: the columns that make up nearly all of a message's size. */
type RowBody = Record<string, unknown>;

interface BodyRow extends RowBody {
  id: string;
  plugin: { arguments: unknown } | null;
}

/**
 * Copy the objects and arrays, share the strings. Readers edit rows in place,
 * and the strings are what takes the memory.
 */
const copyJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(copyJson);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJson(item)]));
};

/**
 * Identifies the stored row versions a body came from. Postgres writes a new
 * tuple for every update, so any change moves at least one of these.
 */
const rowVersion = sql<string>`concat_ws('/', ${messages}.xmin, ${messages}.ctid, ${messagePlugins}.xmin, ${messagePlugins}.ctid)`;

/**
 * Message bodies one caller keeps between repeated reads of a conversation.
 *
 * A read given this cache still runs its whole query, so membership, order and
 * scope always come from the database. Only the bodies of rows that have not
 * changed since the previous read stay there.
 *
 * It holds the last read's rows and lives as long as whoever repeats the read.
 */
export class MessageRowCache {
  private rows = new Map<string, { body: RowBody; version: string }>();
  private shape?: string;

  /**
   * Plan one read. `body` maps body keys to what they select; `shape` names the
   * projection behind it, since a body read under another one is not reusable.
   */
  plan<T extends Record<string, AnyColumn | SQL>>(shape: string, body: T) {
    const known = this.shape === shape ? this.rows : new Map<string, never>();
    const versions = Object.fromEntries([...known].map(([id, row]) => [id, row.version]));
    const keys = Object.keys(body);

    const select = Object.fromEntries(
      Object.entries(body).map(([key, column]) => {
        const value = sql`CASE WHEN held_rows.id IS NULL THEN ${column} END`;
        return [key, is(column, Column) ? value.mapWith(column) : value];
      }),
    ) as T;

    return {
      /** Matches a row only while the version this cache holds is still stored. */
      join: {
        on: sql`held_rows.id = ${messages.id} AND held_rows.version = ${rowVersion}`,
        table: sql`json_each_text(${JSON.stringify(versions)}::json) AS held_rows(id, version)`,
      },
      /** Fill in the bodies that stayed in the database and keep this read's rows. */
      resolve: <R extends BodyRow>(result: R[]): R[] => {
        const next: typeof this.rows = new Map();
        const resolved = result.map((item) => {
          const { heldVersion, isHeld, ...row } = item as BodyRow;
          const entry = isHeld
            ? known.get(item.id)!
            : {
                body: Object.fromEntries(
                  keys.map((key) => [
                    key,
                    key === 'pluginArguments' ? row.plugin?.arguments : row[key],
                  ]),
                ),
                version: heldVersion as string,
              };
          next.set(item.id, entry);

          const { pluginArguments, ...rest } = copyJson(entry.body) as RowBody;
          return {
            ...row,
            ...rest,
            plugin: row.plugin && { ...row.plugin, arguments: pluginArguments },
          } as unknown as R;
        });
        this.rows = next;
        this.shape = shape;
        return resolved;
      },
      select,
      state: {
        heldVersion: rowVersion,
        isHeld: sql<boolean>`held_rows.id IS NOT NULL`,
      },
    };
  }
}
