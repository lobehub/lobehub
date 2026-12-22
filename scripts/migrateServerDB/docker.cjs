const path = require('node:path');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const migrator = require('drizzle-orm/node-postgres/migrator');
const { PGVECTOR_HINT } = require('./errorHint');
const { assertPgSearchReady, PgSearchNotReadyError } = require('./pgSearchGuard');
const { assertMigrationJournalApplied, MigrationJournalMismatchError } = require('./journalGuard');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set, please set it in your environment variables.');
}

const client = new Pool({ connectionString: process.env.DATABASE_URL });

const db = drizzle(client);

const migrationsFolder = path.join(__dirname, './migrations');

const runMigrations = async () => {
  console.log('[Database] Start to migration...');
  await migrator.migrate(db, { migrationsFolder });
  await assertMigrationJournalApplied((text) => client.query(text), {
    defaultMode: 'error',
    migrationsFolder,
  });
  await assertPgSearchReady((text) => client.query(text));

  console.log('✅ database migration pass.');
  console.log('-------------------------------------');
  process.exit(0);
};

runMigrations().catch((err) => {
  if (err instanceof PgSearchNotReadyError || err instanceof MigrationJournalMismatchError) {
    console.error(err.message);
    process.exit(1);
  }

  console.error(
    '❌ Database migrate failed. Please check your database is valid and DATABASE_URL is set correctly. The error detail is below:',
  );
  console.error(err);

  if (err.message.includes('extension "vector" is not available')) {
    console.info(PGVECTOR_HINT);
  }

  process.exit(1);
});
