import { randomUUID } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';

import { archiveRoot, digest, schema } from './codec';

export const db = await getTestDB();
export const userId = 'archive-' + randomUUID();
export const deploymentId = 'test-deployment';
export const operationId = 'op_go_' + randomUUID();
export const root = archiveRoot(JSON.stringify([null, userId]), operationId);
export const expiresAt = Date.now() + 86400000;
export const loop = { deploymentId, epoch: 2, tracePolicy: 'full', traceRef: root };

const memory = new Map<string, Buffer>();
export const bucket = {
  getFileByteArray: vi.fn(async (key: string) => {
    const bytes = memory.get(key);
    if (!bytes) throw Object.assign(new Error('missing object'), { name: 'NoSuchKey' });
    return bytes;
  }),
};
export const damaged = (key: string) => memory.set(key, zstdCompressSync(Buffer.from('damaged')));
const put = (bytes: Buffer, segment = false) => {
  const hash = digest(bytes);
  const key = root + (segment ? hash + '.zst' : 'directory-' + hash + '.json.zst');
  memory.set(key, zstdCompressSync(bytes));
  return segment ? key : hash;
};
const directory = (value: unknown) => put(Buffer.from(JSON.stringify(value)));
export const readOperation = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, operationId)))[0];

export function setupArchive() {
  beforeEach(async () => {
    memory.clear();
    vi.clearAllMocks();
    vi.stubEnv('LOOP_DEPLOYMENT_ID', deploymentId);
    await db.insert(users).values({ id: userId });
    await db.insert(agentOperations).values({
      id: operationId,
      traceS3Key: root + 'snapshot.json.zst',
      appContext: { sourceBinding: sourceBinding({ userId }) },
      userId,
      metadata: { loop },
      status: 'done',
      completionReason: 'done',
      completedAt: new Date(),
      model: 'model',
      provider: 'local',
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
    await db.delete(users).where(eq(users.id, userId));
  });
}

// Synthetic format-2 objects exercise consumer-side trust boundaries.
// The matching Go test also opens real Go revisions with these readers.
export function sample(
  count = 3,
  options: {
    expired?: boolean;
    wrongId?: boolean;
    badParent?: boolean;
    privateField?: boolean;
    foreignSegment?: boolean;
  } = {},
) {
  const pages: Record<number, string> = {};
  const links: Record<number, string> = {};
  let leaf: Record<number, unknown> = {};
  let group: Record<number, unknown> = {};
  let last = '';
  for (let n = 1; n <= count; n++) {
    const startedAt = 100 * n;
    const name = 'message-' + n;
    const list = 'list-' + n;
    const data = { role: 'user', content: 'hello ' + n };
    const node = { refs: [name] };
    const content = Buffer.from(
      JSON.stringify({
        stepIndex: n - 1,
        stepType: 'call_llm',
        startedAt,
        completedAt: startedAt + 42,
        executionTimeMs: 42,
        loop: { iterationNo: n, schema },
        totalTokens: 10,
        totalCost: 0,
        ...(options.privateField && { sensitive: { api_key: 'not-a-real-key' } }),
        contextEngine: { pool: { [name]: data, [list]: node }, outputRef: list },
        events: [],
      }),
    );
    last = put(content, true);
    leaf[n] = {
      seq: n,
      operationId,
      startedAt: new Date(startedAt),
      completedAt: new Date(startedAt + 42),
      iterationNo: n,
      epoch: 2,
      digest: digest(content),
      objectOffset: 0,
      sizeBytes: content.byteLength,
      stepType: 'call_llm',
      objectKey: options.foreignSegment ? 'foreign/' + last : last,
      poolIndex: {
        entries: [
          [digest(name), digest(JSON.stringify(data))],
          [digest(list), digest(JSON.stringify(node))],
        ],
        inputs: [],
        output: digest(list),
        list: { refs: [digest(name)] },
        version: 1,
      },
    };
    group[n] = [n, options.badParent ? n : 0, [], []];
    if (n % 32 === 0 || n === count) {
      pages[n - ((n - 1) % 32)] = directory(leaf);
      leaf = {};
    }
    if (n % 128 === 0 || n === count) {
      links[n - ((n - 1) % 128)] = directory(group);
      group = {};
    }
  }
  const archive = {
    coveredSeq: count,
    expectedSeq: count,
    receivedSeq: count,
    operationId: options.wrongId ? 'other' : operationId,
    expiresAt: new Date(options.expired ? 0 : expiresAt),
    deploymentId,
    state: 'ready',
    epoch: 2,
  };
  const first = directory({
    format: 2,
    archive: { ...archive, revision: 1, state: 'recording', expectedSeq: null },
    pages,
    links,
    versions: {},
  });
  const exportKey = root + 'snapshot-2.json.zst';
  const ref = directory({
    format: 2,
    archive: { ...archive, revision: 2, exportKey },
    pages,
    links,
    completion: { seq: count, events: [{ type: 'loop.signal.unknown', timestamp: 123, data: {} }] },
    versions: { 1: directory({ 1: first }) },
  });
  const publication = {
    operationId,
    ref,
    version: ref,
    revision: 2n,
    state: 'ready',
    root,
    exportKey,
    coveredSeq: BigInt(count),
    expectedSeq: BigInt(count),
    acceptedSeq: BigInt(count),
    expiresAtMs: BigInt(expiresAt),
  };
  return { last, publication };
}
