import path from 'node:path/posix';

import * as schemas from '@lobechat/database/schemas';
import { asc, eq, getTableColumns, is } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PgTable } from 'drizzle-orm/pg-core';

import type { Api } from './api';

export const USER_ID = 'user_eval';

/** What the user has before the question is asked. */
export interface Account {
  /** Files in the space of the agent that is asked, by path. */
  files?: Record<string, string>;
  /**
   * The user's models, by provider: every other model is switched off, so an agent that picks a model
   * for another one picks from these. LobeHub's own defaults when omitted.
   */
  models?: Record<string, string[]>;
  /**
   * Rows of LobeHub's tables, by the names of `packages/database/src/schemas`. They keep the ids they
   * are given. `$USER` and `$AGENT` stand for the account and the agent that is asked. `result` returns
   * the same tables as they are after the run, so an empty list only asks for a table.
   */
  tables?: Record<string, Record<string, unknown>[]>;
}

type Row = Record<string, unknown>;

const tableOf = (name: string): PgTable => {
  const table = Object.hasOwn(schemas, name) && (schemas as Record<string, unknown>)[name];
  if (!is(table, PgTable)) throw new Error(`LobeHub has no table "${name}".`);
  return table as PgTable;
};

/** The rows as they are inserted: checked against the table, since an unknown column would be dropped. */
export const toRows = (name: string, rows: Row[], agentId: string): Row[] => {
  const columns = getTableColumns(tableOf(name));
  return rows.map((given) => {
    const row: Row = 'userId' in columns ? { userId: USER_ID } : {};
    for (const [key, value] of Object.entries(given)) {
      const column = Object.hasOwn(columns, key) && columns[key];
      if (!column) throw new Error(`LobeHub's table "${name}" has no column "${key}".`);
      if (value === '$USER') row[key] = USER_ID;
      else if (value === '$AGENT') row[key] = agentId;
      else if (column.dataType === 'date' && typeof value === 'string') row[key] = new Date(value);
      else row[key] = value;
    }
    return row;
  });
};

const offerModels = async (api: Api, offered: Record<string, string[]>) => {
  const providers: { enabled: boolean; id: string }[] = await api(
    'query',
    'aiProvider.getAiProviderList',
    undefined,
  );
  for (const { enabled, id } of providers) {
    const wanted = Object.hasOwn(offered, id);
    if (enabled !== wanted) {
      await api('mutation', 'aiProvider.toggleProviderEnabled', { enabled: wanted, id });
    }
  }
  for (const [id, wanted] of Object.entries(offered)) {
    const models: { enabled: boolean; id: string; type?: string }[] = await api(
      'query',
      'aiModel.getAiProviderModelList',
      { id },
    );
    const chat = models.filter(({ type }) => !type || type === 'chat');
    for (const enabled of [false, true]) {
      const changed = chat.filter(
        (model) => model.enabled !== enabled && wanted.includes(model.id) === enabled,
      );
      if (changed.length === 0) continue;
      await api('mutation', 'aiModel.batchToggleAiModels', {
        enabled,
        id,
        models: changed.map((model) => model.id),
      });
    }
  }
};

export const writeFiles = async (api: Api, files: Record<string, string>, agentId: string) => {
  const folders = new Set(Object.keys(files).map((file) => path.dirname(file)));
  folders.delete('.');
  for (const folder of folders) {
    await api('mutation', 'agentDocument.mkdirDocumentByPath', {
      agentId,
      path: `./${folder}`,
      recursive: true,
    });
  }
  for (const [file, content] of Object.entries(files)) {
    await api('mutation', 'agentDocument.writeDocumentByPath', {
      agentId,
      content,
      createMode: 'if-missing',
      path: `./${file}`,
    });
  }
};

const withDatabase = async <T>(work: (db: NodePgDatabase) => Promise<T>) => {
  const db = drizzle(process.env.DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$client.end();
  }
};

/** Give the account what it has, in the order the parts need each other. */
export const fillAccount = async (api: Api, account: Account, agentId: string) => {
  const { files = {}, models, tables = {} } = account;
  // Checked before anything is written.
  const rows = Object.entries(tables).map(
    ([name, given]) => [name, toRows(name, given, agentId)] as const,
  );
  await withDatabase((db) =>
    db.transaction(async (transaction) => {
      for (const [name, given] of rows) {
        if (given.length > 0) await transaction.insert(tableOf(name)).values(given);
      }
    }),
  );
  if (models) await offerModels(api, models);
  await writeFiles(api, files, agentId);
};

/** The tables as they are now, without embeddings. */
export const readTables = (names: string[]) =>
  withDatabase(async (db) => {
    const tables: Record<string, Row[]> = {};
    for (const name of names) {
      const table = tableOf(name);
      const columns = Object.fromEntries(
        Object.entries(getTableColumns(table)).filter(
          ([, column]) => column.columnType !== 'PgVector',
        ),
      );
      const query = db.select(columns).from(table).$dynamic();
      if (columns.userId) query.where(eq(columns.userId, USER_ID));
      if (columns.createdAt) query.orderBy(asc(columns.createdAt));
      tables[name] = await query;
    }
    return tables;
  });
