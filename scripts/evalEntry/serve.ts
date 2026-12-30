import { spawn } from 'node:child_process';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';

import { Client } from 'pg';

import { USER_ID } from './account';
import { shiftDatabaseClock, withClock } from './clock';
import { STORAGE_URL, withEvalDefaults } from './env';
import { writeState } from './state';
import { serveStorage } from './storage';

const START_SERVER = '/app/startServer.js';

/** Same format as `KeyVaultsGateKeeper.encrypt`. */
const encrypt = (text: string, secret: string) => {
  const key = Buffer.from(secret, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv(`aes-${key.length * 8}-gcm` as 'aes-256-gcm', key, iv);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), sealed].map((part) => part.toString('hex')).join(':');
};

const withClient = async (databaseUrl: string, work: (client: Client) => Promise<void>) => {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
};

/** The only account of this LobeHub, and an API key for it. */
const createAccount = (databaseUrl: string, secret: string, apiKey: string) =>
  withClient(databaseUrl, async (client) => {
    await client.query(
      `INSERT INTO users (id, email, normalized_email, username, full_name, email_verified, onboarding)
       VALUES ($1, 'eval@example.com', 'eval@example.com', 'eval', 'Eval', true, $2)
       ON CONFLICT (id) DO NOTHING`,
      [USER_ID, JSON.stringify({ finishedAt: new Date().toISOString(), version: 1 })],
    );
    await client.query(
      `INSERT INTO api_keys (id, name, key, key_hash, enabled, user_id)
       VALUES ('api_key_eval', 'eval', $1, $2, true, $3)
       ON CONFLICT (id) DO UPDATE SET key = EXCLUDED.key, key_hash = EXCLUDED.key_hash`,
      [encrypt(apiKey, secret), createHmac('sha256', secret).update(apiKey).digest('hex'), USER_ID],
    );
  });

/** Start LobeHub with what an evaluation needs, and make its account. Runs as long as LobeHub does. */
export const serve = async () => {
  let env = withEvalDefaults(process.env);
  const { DATABASE_URL: databaseUrl } = env;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');
  const clockOffset = Number(env.EVAL_CLOCK_OFFSET || 0);
  if (!Number.isInteger(clockOffset)) throw new Error('EVAL_CLOCK_OFFSET is a number of seconds.');
  if (clockOffset) {
    await withClient(databaseUrl, (client) => shiftDatabaseClock(client, clockOffset));
    env = withClock(env, clockOffset);
  }
  if (env.S3_ENDPOINT === STORAGE_URL) serveStorage();

  const server = spawn(process.execPath, [START_SERVER], {
    env: { ...env, DATABASE_DRIVER: env.DATABASE_DRIVER || 'node' },
    stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => server.kill(signal));
  server.on('close', (code) => process.exit(code ?? 143));

  const url = `http://127.0.0.1:${env.PORT || '3210'}`;
  // Migrations run first, so once it answers the tables are there.
  while (!(await fetch(`${url}/api/version`).catch(() => undefined))?.ok) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const apiKey = env.EVAL_API_KEY || `sk-lh-${randomBytes(8).toString('hex')}`;
  await createAccount(databaseUrl, env.KEY_VAULTS_SECRET!, apiKey);
  writeState({ apiKey, url });
  console.log('✅ Eval: ready.');
};
