import { sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

/** Rows of a table, in the order of its columns. Parents come before their children. */
export interface TableRows {
  columns: string[];
  rows: unknown[][];
  table: string;
}

export const clearTables = async (db: LobeChatDatabase, tables: TableRows[]) => {
  for (const { rows, table } of [...tables].reverse())
    if (rows.length > 0 && table !== 'resource_permissions')
      await db.execute(sql`DELETE FROM ${sql.identifier(table)}`);
};

export const fillTables = async (db: LobeChatDatabase, tables: TableRows[]) => {
  for (const { columns, rows, table } of tables) {
    const names = sql.join(
      columns.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const records = rows.map((row) => Object.fromEntries(columns.map((c, at) => [c, row[at]])));
    await db.execute(
      sql`INSERT INTO ${sql.identifier(table)} (${names}) SELECT ${names}
        FROM jsonb_populate_recordset(NULL::${sql.identifier(table)}, ${JSON.stringify(records)}::jsonb)`,
    );
  }
};
