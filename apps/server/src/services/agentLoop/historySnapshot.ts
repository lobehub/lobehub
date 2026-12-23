import { gunzipSync, gzipSync } from 'node:zlib';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import type { UIChatMessage } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import {
  type ModelMessage,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { type Mutation, records } from './execution';
import { sha256, UnrecoverableLaunchError } from './state';

/**
 * The history of one turn, read from the business tables once at admission.
 *
 * `messages` is the finished prompt every claim, approval resume and takeover
 * replays. `rows` are what it was built from: a model switch or a permission
 * change assembles the prompt again from them, never from a second read.
 */
export type HistorySnapshot = {
  /** Messages of this turn the snapshot took in when it was compacted. The
   * worker still holds them and leaves them out of the next request. */
  covered?: string[];
  messages: ModelMessage[];
  /** Files sent as a preview since the request first outgrew its threshold. */
  previewFileIds?: string[];
  rows: UIChatMessage[];
};

/** Points the stored plan at the snapshot it belongs to. */
export type HistoryRef = { chunks: number; digest: string };

// A Redis page holds 16 MiB. Leave room for the other records of a page.
const chunkBytes = 4 * 1024 * 1024;
const collection = 'launch';
const chunkId = (digest: string, index: number) => `history:${digest}:${index}`;

function pack({ messages, ...rest }: HistorySnapshot) {
  const prompt = toBinary(StreamModelRequestSchema, create(StreamModelRequestSchema, { messages }));
  const body = JSON.stringify({ prompt: Buffer.from(prompt).toString('base64'), ...rest });
  return gzipSync(body).toString('base64');
}

function unpack(data: string): HistorySnapshot {
  const { prompt, ...rest } = JSON.parse(gunzipSync(Buffer.from(data, 'base64')).toString());
  const { messages } = fromBinary(StreamModelRequestSchema, Buffer.from(prompt, 'base64'));
  return { messages, ...rest };
}

/** Write the body before anything refers to it. The digest names the content,
 * so repeating an interrupted write is harmless. */
export async function writeHistory(
  db: LobeChatDatabase,
  turnId: string,
  history: HistorySnapshot,
  previous?: HistoryRef,
): Promise<HistoryRef> {
  const data = pack(history);
  const digest = sha256(data);
  const ref = { chunks: Math.max(1, Math.ceil(data.length / chunkBytes)), digest };
  if (previous?.digest === digest) return previous;
  const store = records(db, turnId);
  for (let index = 0; index < ref.chunks; index++)
    await store.replace(
      collection,
      chunkId(digest, index),
      data.slice(index * chunkBytes, (index + 1) * chunkBytes),
      true,
    );
  return ref;
}

/** Drop a body once no stored plan refers to it any more. */
export async function dropHistory(
  db: LobeChatDatabase,
  turnId: string,
  ref: HistoryRef,
  epoch: bigint,
) {
  const store = records(db, turnId, epoch);
  const removals: Mutation[] = [];
  for (let index = 0; index < ref.chunks; index++) {
    const id = chunkId(ref.digest, index);
    const chunk = await store.get(collection, id);
    if (chunk) removals.push({ collection, id, remove: true, version: chunk.version });
  }
  await store.mutate(removals);
}

export async function readHistory(db: LobeChatDatabase, turnId: string, ref: HistoryRef) {
  const store = records(db, turnId);
  let data = '';
  for (let index = 0; index < ref.chunks; index++)
    data += (await store.get<string>(collection, chunkId(ref.digest, index)))?.data ?? '';
  if (sha256(data) !== ref.digest)
    throw new UnrecoverableLaunchError('Missing or invalid turn history');
  return unpack(data);
}
