/** Gives a recorder a database of its own, built from LobeHub's migrations. */
import { createRequire } from 'node:module';
import path from 'node:path';

const packageRoot = path.resolve(import.meta.dirname, '../../../packages/database');
const load = createRequire(path.join(packageRoot, 'package.json'));
const { Client } = load('pg');
const { drizzle } = load('drizzle-orm/node-postgres');
const { migrate } = load('drizzle-orm/node-postgres/migrator');

/** `url` leads to a PostgreSQL with pgvector, as a user who may create databases. */
export const openDatabase = async (url: string) => {
  const admin = new Client({ connectionString: url });
  await admin.connect();
  const name = `record_${process.pid}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const address = new URL(url);
  address.pathname = `/${name}`;
  const client = new Client({ connectionString: address.href });
  const close = async () => {
    await client.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  };
  try {
    await client.connect();
    await migrate(drizzle(client), { migrationsFolder: path.join(packageRoot, 'migrations') });
    // Random rows may name others that do not exist.
    await client.query('SET session_replication_role = replica');
  } catch (error) {
    await close();
    throw error;
  }
  return { client, close };
};
