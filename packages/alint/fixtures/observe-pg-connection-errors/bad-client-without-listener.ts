import { Client } from 'pg';

export const readTables = async (connectionString: string) => {
  // alint-expect
  const client = new Client({ connectionString, statement_timeout: 10_000 });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT table_name FROM information_schema.tables');
    return rows;
  } finally {
    await client.end();
  }
};
