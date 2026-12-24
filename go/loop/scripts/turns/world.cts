/**
 * Runs turns on LobeHub's own agent runtime: its services, database code,
 * context engine and provider clients. Only the network, the tools and the
 * clock are replaced. What the runtime sent and what it read back is kept, in
 * the form cmd/replay-turn takes.
 */
const { load } = require('../rules/kit.cts');
const nodeCrypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { crc32, deflateSync } = require('node:zlib');

type Any = any;
const root = path.resolve(__dirname, '../../../..');

// Storage has to look configured. Nothing is stored.
Object.assign(process.env, { APP_URL: 'https://app.test', S3_ACCESS_KEY_ID: 'offline', S3_BUCKET: 'offline', S3_ENDPOINT: 'https://storage.test', S3_SECRET_ACCESS_KEY: 'offline' });

// --- the clock --------------------------------------------------------------
const Frozen = Date;
const clock = { now: Frozen.parse('2026-01-05T09:00:00.000Z') };
globalThis.Date = class extends Frozen {
  constructor(...args: Any[]) {
    super(...((args.length > 0 ? args : [clock.now]) as [number]));
  }
  static now() {
    return clock.now;
  }
  // structuredClone makes dates of its own kind.
  static [Symbol.hasInstance](value: Any) {
    return Object.prototype.toString.call(value) === '[object Date]';
  }
} as Any;
// Waiting for a retry or a flush takes no time. Redis keeps its own limits.
const wait = globalThis.setTimeout;
globalThis.setTimeout = ((run: Any, ms?: number, ...args: Any[]) => wait(run, /redis/i.test(new Error('wait').stack!) ? ms : Math.min(ms ?? 0, 5), ...args)) as Any;

// --- randomness ---------------------------------------------------------------
// IDs come from the seed, so a recording can be repeated.
let drawn = Number(process.argv[2] ?? 1) * 2_654_435_761;
const draw = () => {
  drawn = (drawn + 0x6d_2b_79_f5) >>> 0;
  let x = Math.imul(drawn ^ (drawn >>> 15), 1 | drawn);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return (x ^ (x >>> 14)) >>> 0;
};
const fill = (into: Any) => {
  const bytes = new Uint8Array(into.buffer ?? into, into.byteOffset ?? 0, into.byteLength);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = draw() & 255;
  return into;
};
const uuid = () => {
  const hex = fill(Buffer.alloc(16)).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
};
Math.random = () => draw() / 2 ** 32;
const bytes = (size: number, done?: Any) => (done ? done(null, fill(Buffer.alloc(size))) : fill(Buffer.alloc(size)));
for (const [name, value] of Object.entries({ getRandomValues: fill, randomBytes: bytes, randomFillSync: fill, randomUUID: uuid })) {
  for (const holder of [nodeCrypto, nodeCrypto.webcrypto]) {
    if (!(name in holder) || Object.getOwnPropertyDescriptor(holder, name)?.configurable === false) continue;
    Object.defineProperty(holder, name, { configurable: true, value });
  }
}
require('node:module').syncBuiltinESMExports();

const json = (value: Any): Any => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const messageOf = (error: Any) => error?.message ?? String(error);
const quiet = console.error;

// --- the network --------------------------------------------------------------
/** Answers one provider request: given its body, the response. */
const network: { answer?: (url: string, body: Any) => Response; bodies: Any[] } = { bodies: [] };
globalThis.fetch = (async (target: Any, init: Any) => {
  const request = target instanceof Request ? target : undefined;
  const url = String(request?.url ?? target);
  if (!network.answer || !url.includes('model.test')) throw new TypeError(`no network: ${url}`);
  const body = String(init?.body ?? (await request?.text()) ?? '');
  network.bodies.push({ body, url });
  return network.answer(url, JSON.parse(body));
}) as Any;

// --- pictures -------------------------------------------------------------------
/** Files by address, and what was read of them as the assets of replay-turn. */
const files: { assets: Record<string, Any>; stored: Record<string, Buffer> } = { assets: {}, stored: {} };
const png = 'image/png';
(globalThis as Any).recordRoot = root;
(globalThis as Any).recordDownload = async (url: string, init?: Any) => {
  const file = files.stored[url];
  if (!file) return new Response(null, { status: 404 });
  const asset = (files.assets[url] ??= {});
  if (init?.method === 'HEAD') {
    asset.head = { bytes: file.length, mimeType: png };
    return new Response(null, { headers: { 'content-length': String(file.length), 'content-type': png } });
  }
  const blob = nodeCrypto.createHash('sha256').update(file).digest('hex');
  if (process.env.BLOBS) fs.writeFileSync(`${process.env.BLOBS}/${blob}`, file);
  asset.source = { blob, mimeType: png };
  return new Response(file, { headers: { 'content-type': png } });
};
require('node:module').registerHooks({
  resolve: (specifier: string, context: Any, next: Any) =>
    specifier === '@lobechat/ssrf-safe-fetch' ? { shortCircuit: true, url: pathToFileURL(`${__dirname}/../offline-fetch.cts`).href } : next(specifier, context),
});
/** A picture of one colour. */
const picture = (side: number, colour: number[]) => {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  const row = Buffer.from([0, ...Array.from({ length: side }, () => colour).flat()]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: side }, () => row)))), chunk('IEND', Buffer.alloc(0)),
  ]);
};

const USER = `user_${process.argv[2]}`;

const { AgentRuntimeService } = load('apps/server/src/services/agentRuntime/index.ts');
const { AiAgentService } = load('apps/server/src/services/aiAgent/index.ts');
const { InMemoryAgentStateManager, InMemoryStreamEventManager } = load('apps/server/src/modules/AgentRuntime/index.ts');
const { ServerLLMTransport } = load('apps/server/src/modules/AgentRuntime/adapters/ServerLLMTransport.ts');
const { ServerContextBuilder } = load('apps/server/src/modules/AgentRuntime/adapters/ServerContextBuilder.ts');
const { ServerToolTransport } = load('apps/server/src/modules/AgentRuntime/adapters/ServerToolTransport.ts');
const { resolveServerCallLlmTooling } = load('apps/server/src/modules/AgentRuntime/adapters/serverCallLlmTooling.ts');
const { ToolExecutionService } = load('apps/server/src/services/toolExecution/index.ts');
const { ModelRuntime } = load('packages/model-runtime/src/core/ModelRuntime.ts');
const { baseRuntimeMap } = load('packages/model-runtime/src/core/RouterRuntime/baseRuntimeMap.ts');
const { providerRuntimeMap } = load('packages/model-runtime/src/runtimeMap.ts');
const { getTestDB } = load('packages/database/src/core/getTestDB.ts');
const { FileService } = load('apps/server/src/services/file/index.ts');
const { MessageModel } = load('packages/database/src/models/message/index.ts');
const schema = load('packages/database/src/schemas/index.ts');

/** A database in which no two rows were written in the same millisecond, as those have no order. */
const openDB = async () => {
  const db = await getTestDB();
  const spaced = (into: Any) => {
    const { insert } = into;
    into.insert = (...args: Any[]) => {
      clock.now += 1;
      return insert.apply(into, args);
    };
    return into;
  };
  const { transaction } = db;
  db.transaction = (run: Any, ...args: Any[]) => transaction.call(db, (tx: Any) => run(spaced(tx)), ...args);
  return spaced(db);
};

/** Removes the keys of an earlier recording. */
const forget = async (pattern: string) => {
  const Redis = require(require.resolve('ioredis', { paths: [`${root}/apps/server`, root] }));
  const redis = new (Redis.default ?? Redis)(process.env.REDIS_URL);
  for (let cursor = '0'; ; ) {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
    if (keys.length > 0) await redis.del(...keys);
    if ((cursor = next) === '0') break;
  }
  await redis.quit();
};

module.exports = {
  AgentRuntimeService, AiAgentService, FileService, InMemoryAgentStateManager, InMemoryStreamEventManager, MessageModel, ModelRuntime,
  ServerContextBuilder, ServerLLMTransport, ServerToolTransport, ToolExecutionService, USER, clock, files, forget, json, load, messageOf,
  network, nodeCrypto, openDB, picture, quiet, resolveServerCallLlmTooling, runtimes: { ...providerRuntimeMap, ...baseRuntimeMap }, schema,
};
