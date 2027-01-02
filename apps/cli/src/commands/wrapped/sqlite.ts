export interface ReadonlySqliteHandle {
  all: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) => T[];
  close: () => void;
  get: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) => T | undefined;
}

interface NodeSqliteModule {
  DatabaseSync?: new (
    filename: string,
    options?: { readOnly?: boolean },
  ) => {
    close: () => void;
    prepare: (sql: string) => {
      all: (...params: unknown[]) => unknown[];
      get: (...params: unknown[]) => unknown;
    };
  };
}

let sqliteModulePromise: Promise<NodeSqliteModule | null> | null = null;

const loadNodeSqlite = async (): Promise<NodeSqliteModule | null> => {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite')
      .then((mod) => mod as unknown as NodeSqliteModule)
      .catch(() => null);
  }
  return sqliteModulePromise;
};

/**
 * Opens a local SQLite database in read-only mode using Node's built-in `node:sqlite`.
 * Returns `null` gracefully if `node:sqlite` is unavailable or the file cannot be opened.
 */
export const openReadonlySqlite = async (
  filePath: string,
): Promise<ReadonlySqliteHandle | null> => {
  const mod = await loadNodeSqlite();
  if (!mod?.DatabaseSync) return null;

  try {
    const db = new mod.DatabaseSync(filePath, { readOnly: true });
    return {
      all: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]): T[] =>
        db.prepare(sql).all(...params) as T[],
      close: () => {
        try {
          db.close();
        } catch {
          // Ignore close failures on read-only handles.
        }
      },
      get: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined =>
        db.prepare(sql).get(...params) as T | undefined,
    };
  } catch {
    return null;
  }
};
