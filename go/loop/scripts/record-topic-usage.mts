// Records what recomputeTopicUsage of LobeHub stores for random topics.
// Usage: tsx record-topic-usage.mts <database url> <seed> <count>
import { createRequire } from 'node:module';
import path from 'node:path';

import { openDatabase } from './database.mts';

const root = path.resolve(import.meta.dirname, '../../..');
const [url, seed, count] = process.argv.slice(2);
const database = path.resolve(root, 'packages/database');
const load = createRequire(path.join(database, 'package.json'));
const { drizzle } = load('drizzle-orm/node-postgres');
const { recomputeTopicUsage } = await import(path.join(database, 'src/models/topicUsage.ts'));

let state = Number(seed);
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p: number) => random() < p;
const int = (max: number) => Math.floor(random() * max);
const pick = <T,>(items: T[]) => items[int(items.length)];
const some = (count: number, make: () => unknown) => Array.from({ length: int(count) }, make);
const amount = () => Math.round(random() * 1e6) / 1e7;

const providers = ['p1', 'p2', null];
const models = ['m1', 'm2', null];
const tools = ['web/search', 'Web/crawl', 'web/Search', 'file-read', 'file_read', 'é/x', 'z9', 'z10', ''];
const fields = [
  'totalInputTokens', 'totalOutputTokens', 'totalTokens', 'inputTextTokens', 'inputCachedTokens',
  'inputWriteCacheTokens', 'inputWriteCacheTokens1h', 'inputCacheMissTokens', 'outputTextTokens', 'outputReasoningTokens',
  'acceptedPredictionTokens', 'inputImageTokens', 'outputImageTokens', 'inputToolTokens',
];
const tokens = () => {
  const usage: Record<string, number | null> = {};
  for (const field of fields) if (chance(0.5)) usage[field] = chance(0.05) ? null : int(5000);
  if (chance(0.7)) usage.cost = amount();
  return usage;
};
const message = () => ({
  is_deleted: chance(0.1) || null,
  metadata: chance(0.8)
    ? {
        ...(chance(0.6) && { performance: { duration: int(9000) / 4 } }),
        ...(chance(0.2) && { usage: tokens() }),
        ...(chance(0.1) && { copied: true }),
      }
    : null,
  model: pick(models),
  provider: pick(providers),
  role: chance(0.85) ? 'assistant' : 'user',
  usage: chance(0.6) ? tokens() : null,
  user_id: chance(0.95) ? 'u' : 'other',
});
const operation = () => ({
  cost: chance(0.7)
    ? {
        ...(chance(0.6) && { llm: { total: amount() } }),
        ...(chance(0.6) && {
          tools: {
            byTool: some(4, () => ({ calls: int(9), currency: 'USD', name: pick(tools), totalCost: amount() })),
            total: chance(0.5) ? amount() : 0,
          },
        }),
        ...(chance(0.8) && { total: amount() * 3 }),
      }
    : null,
  model: pick(models),
  provider: pick(providers),
  usage: chance(0.7)
    ? {
        ...(chance(0.5) && {
          humanInteraction: { approvalRequests: int(3), promptRequests: 0, selectRequests: int(2), totalWaitingTimeMs: int(900) },
        }),
        ...(chance(0.7) && {
          tools: {
            byTool: some(5, () => ({ calls: int(9), errors: int(2), name: pick(tools), totalTimeMs: int(900) })),
            totalCalls: int(20),
            totalTimeMs: int(5000),
          },
        }),
      }
    : null,
});

const { client, close } = await openDatabase(url);
try {
  await client.query(`INSERT INTO users (id) VALUES ('u'), ('other')`);
  const db = drizzle(client);
  for (let i = 0; i < Number(count); i++) {
    const topic = 't' + i;
    const rows = { messages: some(7, message), operations: some(5, operation) };
    await client.query(`INSERT INTO topics (id, user_id, total_tokens) VALUES ($1, 'u', 1)`, [topic]);
    await client.query(
      `INSERT INTO messages (id, topic_id, role, user_id, provider, model, usage, metadata, is_deleted)
       SELECT $1 || '-' || n, $1, role, user_id, provider, model, usage, metadata, is_deleted
       FROM ROWS FROM (jsonb_to_recordset($2) AS (role text, user_id text, provider text, model text, usage jsonb, metadata jsonb, is_deleted bool)) WITH ORDINALITY AS r(role, user_id, provider, model, usage, metadata, is_deleted, n)`,
      [topic, JSON.stringify(rows.messages)],
    );
    await client.query(
      `INSERT INTO agent_operations (id, topic_id, status, user_id, provider, model, usage, cost)
       SELECT $1 || '-' || n, $1, 'done', 'u', provider, model, usage, cost
       FROM ROWS FROM (jsonb_to_recordset($2) AS (provider text, model text, usage jsonb, cost jsonb)) WITH ORDINALITY AS r(provider, model, usage, cost, n)`,
      [topic, JSON.stringify(rows.operations)],
    );
    await db.transaction((tx: never) => recomputeTopicUsage(tx, 'u', topic));
    const { rows: [saved] } = await client.query(
      `SELECT usage, cost, total_cost, total_input_tokens, total_output_tokens, total_tokens FROM topics WHERE id = $1`,
      [topic],
    );
    console.log(JSON.stringify({ ...rows, topic: saved }));
  }
} finally {
  await close();
}
