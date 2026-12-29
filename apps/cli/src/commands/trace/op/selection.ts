import { InspectError, type StepSnapshot } from '@lobechat/agent-tracing';
import { isGoOperation } from '@lobechat/const/operationId';

import { getTrpcClient, type TrpcClient } from '../../../api/client';

export async function operationsForMessage(
  client: TrpcClient,
  messageId: string,
  topicId?: string,
) {
  const query = (cursor?: string) =>
    client.agentTrace.operationsByMessage.query({
      messageId,
      ...(topicId && { topicId }),
      ...(cursor && { cursor }),
    });
  const first = await query();
  const rows = [...first.data];
  const seen = new Set<string>();
  let next = first.nextCursor;
  while (next) {
    if (seen.has(next)) throw new Error('Repeated trace lookup cursor.');
    seen.add(next);
    const page = await query(next);
    rows.push(...page.data);
    next = page.nextCursor;
  }
  return rows;
}

/** Resolve only explicit message references. Local file and URL targets do
 * not require an account, and a multi-run message must never pick a winner. */
export function resolveTraceTarget(
  target: string,
  selected?: string,
  client?: TrpcClient,
): Promise<string>;
export function resolveTraceTarget(
  target: string | undefined,
  selected?: string,
  client?: TrpcClient,
): Promise<string | undefined>;
export async function resolveTraceTarget(
  target: string | undefined,
  selected?: string,
  client?: TrpcClient,
) {
  if (!target) {
    if (selected) throw new Error('--operation requires a message or operation ID.');
    return target;
  }
  if (!/^msg_[a-zA-Z0-9_-]+$/.test(target)) {
    if (selected && selected !== target)
      throw new Error('--operation must match the supplied operation ID.');
    return target;
  }
  const data = await operationsForMessage(client ?? (await getTrpcClient()), target);
  const operations = new Set<string>(data.map((row: { operationId: string }) => row.operationId));
  if (!operations.size) throw new Error(`No visible operations for message ${target}.`);
  if (selected && operations.has(selected)) return selected;
  if (!selected && operations.size === 1) return [...operations][0]!;
  const reason = selected ? 'The selected operation does not match' : 'Multiple operations match';
  throw new Error(
    `${reason} ${target}. Choose --operation <id> from: ${[...operations].join(', ')}`,
  );
}

/**
 * Explicit Go operation IDs are lookups by their current authorization.
 * A denied, missing or incomplete step must not be replaced with a cached
 * archive, or trigger a signed download of another trace publication.
 */
export async function loadTraceSelection(
  target: string | undefined,
  query: { stepIndex: number; compareTo?: number } | undefined,
): Promise<StepSnapshot[] | undefined> {
  if (!isGoOperation(target) || !query) return;
  for (const index of [query.stepIndex, query.compareTo])
    if (index !== undefined && !(Number.isSafeInteger(index) && index >= 0))
      throw new InspectError('Expected a non-negative step index.');
  const client = await getTrpcClient();
  const { data } = await client.agentTrace.getTraceStep.query({ operationId: target, ...query });
  if (
    data.operationId !== target ||
    data.step?.stepIndex !== query.stepIndex ||
    (query.compareTo !== undefined && data.comparison?.stepIndex !== query.compareTo)
  ) {
    throw new Error('Unexpected step in trace publication.');
  }
  return query.compareTo === undefined || !data.comparison
    ? [data.step]
    : [data.step, data.comparison];
}
