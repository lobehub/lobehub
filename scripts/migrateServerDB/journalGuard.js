/**
 * Startup guard for databases whose migration history does not match this build's journal.
 *
 * Drizzle's migrator only reads the newest `created_at` in `drizzle.__drizzle_migrations` and runs
 * the journal entries newer than it. A database that ran migrations from another history (another
 * branch, a restored dump, a reused database) can sit at the newest watermark while older entries
 * of this journal never ran: the migrator prints "migration pass", the server starts, and the
 * missing columns surface later as runtime errors, or as a later migration failing on them.
 *
 * After the migrator has run, every journal entry at or below the watermark must have a record.
 * Records the journal does not know (reverted or foreign migrations) are allowed.
 *
 * `MIGRATION_JOURNAL_CHECK` chooses what a mismatch does: `error` stops the start, `warn` logs it,
 * `off` skips the check. Each entrypoint passes its own default.
 *
 * Plain CommonJS because the Docker image runs it beside `docker.cjs` without bundling.
 */
/* oxlint-disable typescript/no-require-imports -- loaded by docker.cjs as CommonJS. */
const fs = require('node:fs');
const path = require('node:path');

const MODES = new Set(['error', 'off', 'warn']);

class MigrationJournalMismatchError extends Error {
  constructor(message, missing) {
    super(message);
    this.name = 'MigrationJournalMismatchError';
    this.missing = missing;
  }
}

/** @param {string} migrationsFolder */
const readJournalEntries = (migrationsFolder) => {
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  );

  return journal.entries.map(({ tag, when }) => ({ tag, when: Number(when) }));
};

/**
 * @param {{ tag: string, when: number }[]} entries
 * @param {number[]} appliedCreatedAt
 * @returns {{ tag: string, when: number }[]} journal entries the database skipped
 */
const findSkippedEntries = (entries, appliedCreatedAt) => {
  if (appliedCreatedAt.length === 0) return [];

  const applied = new Set(appliedCreatedAt);
  const watermark = Math.max(...appliedCreatedAt);

  return entries.filter(({ when }) => when <= watermark && !applied.has(when));
};

/** @param {string | undefined} value @param {'error' | 'off' | 'warn'} fallback */
const resolveMode = (value, fallback) => {
  const mode = value?.trim().toLowerCase();
  return mode && MODES.has(mode) ? mode : fallback;
};

const formatMessage = (skipped) =>
  [
    `❌ The database migration history does not match this build: ${skipped.length} migration(s) older than the newest applied one never ran, so their tables or columns are missing:`,
    ...skipped.map(({ tag }) => `   - ${tag}`),
    'The migrator only runs migrations newer than the latest record in drizzle.__drizzle_migrations, so it will not apply these by itself.',
    'This usually means the database was migrated from another migration history (another branch, a restored dump, a reused database).',
    'Fix it by running the SQL files above against the database and inserting their records, or by migrating a fresh database.',
    'Set MIGRATION_JOURNAL_CHECK=warn to start anyway.',
  ].join('\n');

/**
 * @param {(text: string) => Promise<{ rows: Record<string, unknown>[] }>} query
 * @param {{ defaultMode: 'error' | 'off' | 'warn', env?: Record<string, string | undefined>, log?: (message: string) => void, migrationsFolder: string }} options
 */
const assertMigrationJournalApplied = async (query, options) => {
  const env = options.env ?? process.env;
  const mode = resolveMode(env.MIGRATION_JOURNAL_CHECK, options.defaultMode);
  if (mode === 'off') return;

  const table = await query(`SELECT to_regclass('drizzle.__drizzle_migrations') AS name`);
  if (!table.rows[0]?.name) return;

  const records = await query('SELECT created_at FROM drizzle.__drizzle_migrations');
  const appliedCreatedAt = records.rows
    .map(({ created_at }) => Number(created_at))
    .filter((value) => Number.isFinite(value));

  const skipped = findSkippedEntries(
    readJournalEntries(options.migrationsFolder),
    appliedCreatedAt,
  );
  if (skipped.length === 0) return;

  const message = formatMessage(skipped);
  if (mode === 'warn') {
    (options.log ?? console.warn)(message);
    return;
  }

  throw new MigrationJournalMismatchError(message, skipped);
};

module.exports = {
  assertMigrationJournalApplied,
  findSkippedEntries,
  MigrationJournalMismatchError,
  readJournalEntries,
  resolveMode,
};
