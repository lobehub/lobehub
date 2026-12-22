import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';
import type { TracePublication } from '@/server/modules/AgentLoop/proto/trace_pb';

import { authorizeTraceReads, traceAccessInput } from './traceArchive/authority';
import { lookupTracePublications } from './traceArchive/publications';
import { snapshotRevision } from './traceDestination';

const consumer = z.enum(['context-lint', 'cache-break']);
const cursor = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})-(?:0|[1-9]\d{0,9})$/)
  .refine(
    (value) =>
      Number.isSafeInteger(Number(value.split('-')[0])) &&
      Number(value.split('-')[1]) <= 2147483647,
  );

function follows(previous: string, current: string) {
  if (!previous) return true;
  const [at, sequence] = current.split('-').map(Number);
  const [before, offset] = previous.split('-').map(Number);
  return at > before || (at === before && sequence > offset);
}

export const traceRequest = z.union([
  traceAccessInput,
  traceAccessInput
    .extend({ lookup: z.literal(true), purpose: z.literal('status') })
    .refine(({ items }) =>
      items.every((item) => item.id.startsWith('op_go_') && Object.keys(item).length === 1),
    ),
  z
    .strictObject({
      actorId: consumer,
      deploymentId: traceAccessInput.shape.deploymentId,
      feed: z.strictObject({ cursor: cursor.optional(), limit: z.number().int().min(1).max(256) }),
      purpose: consumer,
    })
    .refine((input) => input.purpose === input.actorId),
]);

function counter(value: bigint) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid trace counter');
  return n;
}

function summary(p: TracePublication) {
  const revision = counter(p.revision);
  const retired = p.state === 'expired' || p.state === 'revoked';
  if (
    !revision ||
    (!retired &&
      (!['recording', 'pending', 'ready', 'incomplete'].includes(p.state) ||
        p.version !== p.ref ||
        !/^[a-f0-9]{64}$/.test(p.ref)))
  )
    throw new Error('Invalid trace publication');
  const exportRevision =
    !retired && counter(p.coveredSeq) > 0 && counter(p.expiresAtMs) > Date.now()
      ? snapshotRevision(p.root, p.exportKey, revision, p.state)
      : undefined;
  // Project counters and an immutable directory digest only. The read token
  // cannot be used to discover object paths, runtime errors or trace payloads.
  return {
    archive: {
      covered: counter(p.coveredSeq),
      expected: p.state === 'recording' ? null : counter(p.expectedSeq),
      expiresAt: counter(p.expiresAtMs),
      format: 2 as const,
      received: counter(p.acceptedSeq),
      ref: retired ? '' : p.version,
      revision,
      state: retired ? 'expired' : p.state,
    },
    exported: exportRevision !== undefined,
    ...(exportRevision !== undefined && { exportRevision }),
    id: p.operationId,
  };
}

function event(p: TracePublication) {
  if (p.state === 'revoked' || p.state === 'expired') return p.state;
  return p.exportKey ? 'export' : 'revision';
}

export async function resolveTraceRequest(
  db: LobeChatDatabase,
  input: z.infer<typeof traceRequest>,
) {
  const { actorId, deploymentId } = input;
  if ('feed' in input) {
    const { cursor: after = '', limit } = input.feed;
    const page = await lookupTracePublications({
      deploymentId,
      operationIds: [],
      cursor: after,
      limit,
      feed: true,
    });
    if (page.items.length > limit) throw new Error('Unbounded publication page');
    const ids = [...new Set(page.items.map((p) => p.operationId))];
    const permitted = new Set<string>();
    for (let start = 0; start < ids.length; start += 32) {
      const items = ids.slice(start, start + 32).map((id) => ({ id }));
      const { allowed } = await authorizeTraceReads(db, {
        actorId,
        deploymentId,
        items,
        purpose: 'status',
      });
      for (const id of allowed) permitted.add(id);
    }
    // Preserve a contiguous cursor even when the operation was deleted.
    // Withhold the id and revision of any operation the actor cannot see.
    let previous = after;
    const items = page.items.map((p) => {
      const position = cursor.safeParse(p.cursor);
      if (
        !position.success ||
        !follows(previous, p.cursor) ||
        BigInt(p.cursor.split('-')[0]) !== p.publishedAtUs
      )
        throw new Error('Invalid publication position');
      previous = p.cursor;
      if (!permitted.has(p.operationId)) return { cursor: p.cursor, event: 'revoked' as const };
      return {
        cursor: p.cursor,
        id: p.operationId,
        event: event(p),
        revision: counter(p.revision),
      };
    });
    return { items };
  }
  const result = await authorizeTraceReads(db, input);
  if (!('lookup' in input)) return result;
  if (!result.allowed.length) return { ...result, publications: [] };
  const allowed = new Set(result.allowed);
  const { items } = await lookupTracePublications({
    deploymentId,
    operationIds: result.allowed,
    feed: false,
    cursor: '',
    limit: allowed.size,
  });
  const publications = items.map((p) => {
    if (!allowed.delete(p.operationId)) throw new Error('Unexpected publication');
    return summary(p);
  });
  return { ...result, publications };
}
