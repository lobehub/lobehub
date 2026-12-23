import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import type { ExecutionSnapshot } from '@lobechat/agent-tracing';

import type { LatestTrace } from './latest';
import type { TracedOperation } from './operation';
import type { TraceStores } from './storage';

/**
 * Traces written by the Go worker (`internal/trace`, `internal/engine`) against
 * its fake storage, with made-up conversations.
 */
interface Fixture {
  /** Every object of the recording, by its name under `root`. */
  objects: Record<string, string>;
  operationId: string;
  /** The place of the finished trace. */
  path: string;
  root: string;
  /** What the provider got, by the ID of the call. */
  sent: Record<string, string>;
  states: Record<
    string,
    { index?: Record<string, unknown>; latest: LatestTrace; snapshot?: string }
  >;
}

const directory = path.join(import.meta.dirname, '__fixtures__');
export const fixtureNames = readdirSync(directory).map((name) => name.replace('.json', ''));
export const readFixture = (name: string) =>
  JSON.parse(readFileSync(path.join(directory, `${name}.json`), 'utf8')) as Fixture;

export class MemoryObjects {
  readonly files = new Map<string, Uint8Array>();
  readonly reads: string[] = [];

  async createPreSignedUrlForPreview(key: string, expiresIn?: number) {
    return `signed:${key}?${expiresIn}`;
  }

  async exists(key: string) {
    return this.files.has(key);
  }

  async getFileByteArray(key: string) {
    this.reads.push(key);
    const file = this.files.get(key);
    if (!file) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
    return file;
  }

  async listFileKeys(prefix: string, limit = 1000, startAfter = '') {
    return [...this.files.keys()]
      .filter((key) => key.startsWith(prefix) && key > startAfter)
      .sort()
      .slice(0, limit);
  }

  putJson(key: string, value: unknown) {
    this.files.set(key, Buffer.from(JSON.stringify(value)));
  }
}

export function openFixture(name: string, state = 'finished') {
  const fixture = readFixture(name);
  const { index, latest, snapshot } = fixture.states[state];
  const recordings = new MemoryObjects();
  const snapshots = new MemoryObjects();
  for (const [name, bytes] of Object.entries(fixture.objects))
    recordings.files.set(fixture.root + name, Buffer.from(bytes, 'base64'));
  recordings.putJson(`${fixture.root}latest.json`, latest);
  for (const [key, entry] of Object.entries(index ?? {})) recordings.putJson(key, entry);
  if (snapshot) snapshots.files.set(fixture.path, Buffer.from(snapshot, 'base64'));

  const synthetic = fixture.operationId === 'op';
  const operation = {
    agentId: synthetic ? 'agt' : 'agt_fixture',
    completedAt: latest.state === 'recording' ? null : new Date(1_766_500_000_000),
    id: fixture.operationId,
    // The columns as they are when a turn was accepted.
    metadata: { loop: { deploymentId: 'test' } },
    topicId: synthetic ? 'tpc' : 'tpc_fixture',
    // Go names the place once the turn waits or ends.
    traceS3Key: latest.state === 'recording' && state !== 'waiting' ? null : fixture.path,
    userId: synthetic ? 'u' : 'user-fixture',
    workspaceId: null,
  } satisfies TracedOperation & { agentId: string; topicId: string };
  const stores: TraceStores & { recordings: MemoryObjects } = { recordings, snapshots };
  return {
    fixture,
    /** Like after the recordings were cleaned up. */
    archived: { recordings: new MemoryObjects(), snapshots },
    latest,
    operation,
    snapshot: snapshot ? parseSnapshot(Buffer.from(snapshot, 'base64')) : undefined,
    snapshots,
    stores,
  };
}

const parseSnapshot = (bytes: Uint8Array) =>
  JSON.parse(zstdDecompressSync(bytes).toString('utf8')) as ExecutionSnapshot;
