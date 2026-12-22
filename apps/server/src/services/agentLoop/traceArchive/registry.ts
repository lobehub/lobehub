import { and, inArray, sql } from 'drizzle-orm';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readableOperationSource } from '@/database/utils/operationSource';
import type { TracePublication } from '@/server/modules/AgentLoop/proto/trace_pb';

import { archiveRoot, snapshotRevision } from '../traceDestination';
import { lookupTracePublications } from './publications';

export type Summary = {
  root: string;
  ref: string;
  revision: number;
  state: string;
  covered: number;
  received: number;
  expected: number | null;
  expiresAt: number;
  exportKey?: string;
};

type Owner = {
  id: string;
  userId: string;
  workspaceId: string | null;
  deployment: string | null;
  prefix: string | null;
};

export const prefixColumn = sql<string | null>`${op.metadata} #>> '{loop,traceRef}'`;
export const deploymentColumn = sql<string | null>`${op.metadata} #>> '{loop,deploymentId}'`;

// Treat the publication as an untrusted locator. The original plan fixes the
// tenant and operation namespace. No host reader creates objects or revisions.
export function checkedPublication(owner: Owner, p: TracePublication): Summary | undefined {
  const root = archiveRoot(JSON.stringify([owner.workspaceId, owner.userId]), owner.id);
  if (owner.id !== p.operationId || root !== owner.prefix) return;
  const [revision, covered, received, expected, expiresAt] = [
    p.revision,
    p.coveredSeq,
    p.acceptedSeq,
    p.expectedSeq,
    p.expiresAtMs,
  ].map(Number);
  if (
    ![revision, covered, received, expected, expiresAt].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !revision
  )
    return;
  if (p.state === 'revoked' || p.state === 'expired' || expiresAt <= Date.now())
    return {
      root,
      ref: '',
      revision,
      state: 'expired',
      covered: 0,
      received: 0,
      expected: null,
      expiresAt,
    };
  if (
    p.root !== root ||
    p.ref !== p.version ||
    !/^[a-f0-9]{64}$/.test(p.ref) ||
    covered > received ||
    !['ready', 'recording', 'pending', 'incomplete'].includes(p.state) ||
    (p.state === 'ready' && (expected !== covered || received !== covered))
  )
    return;
  const exportKey =
    covered > 0 && snapshotRevision(root, p.exportKey, revision, p.state) !== undefined
      ? p.exportKey
      : undefined;
  return {
    root,
    ref: p.ref,
    revision,
    state: p.state,
    covered,
    received,
    expected: p.state === 'recording' ? null : expected,
    expiresAt,
    exportKey,
  };
}

export async function publicationHeads(
  owners: Owner[],
  deploymentId = process.env.LOOP_DEPLOYMENT_ID,
) {
  const heads = new Map<string, Summary>();
  if (!deploymentId) return heads;
  const authorized = new Map(
    owners.filter((o) => o.deployment === deploymentId && o.prefix).map((o) => [o.id, o]),
  );
  const ids = [...authorized.keys()];
  for (let start = 0; start < ids.length; start += 256) {
    const operationIds = ids.slice(start, start + 256);
    const { items } = await lookupTracePublications({
      deploymentId,
      operationIds,
      feed: false,
      limit: operationIds.length,
      cursor: '',
    });
    for (const p of items) {
      const row = authorized.get(p.operationId);
      if (!row || !operationIds.includes(p.operationId) || heads.has(p.operationId))
        throw new Error('Invalid publication batch');
      const head = checkedPublication(row, p);
      if (head) heads.set(p.operationId, head);
    }
  }
  return heads;
}

export async function retainedHeads(db: LobeChatDatabase, ids: string[]) {
  if (!ids.length) return new Map<string, Summary>();
  const rows = await db
    .select({
      id: op.id,
      userId: op.userId,
      workspaceId: op.workspaceId,
      deployment: deploymentColumn,
      prefix: prefixColumn,
    })
    .from(op)
    .where(
      and(
        inArray(op.id, ids),
        readableOperationSource(),
        sql`jsonb_exists(${op.appContext},'sourceBinding')`,
        sql`${op.metadata} #>> '{loop,tracePolicy}'='full'`,
      ),
    );
  return publicationHeads(rows);
}

export async function archiveSummaries(db: LobeChatDatabase, ids: string[]) {
  const heads = await retainedHeads(db, ids);
  return new Map(
    [...heads].map(
      ([id, h]) =>
        [
          id,
          {
            id,
            covered: h.covered,
            expected: h.expected,
            version: h.revision,
            state: h.state,
            exported: !!h.exportKey,
          },
        ] as const,
    ),
  );
}
