import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

let reportsDB: ReturnType<typeof drizzle> | undefined;

export const getReportsDB = () => {
  // alint-expect
  reportsDB ??= drizzle(new pg.Pool({ connectionString: process.env.REPORTS_DATABASE_URL }));
  return reportsDB;
};
