import { parseRequestClient } from '@lobechat/const';
import type { RequestClient, TaskContext } from '@lobechat/types';
import debug from 'debug';

const log = debug('lobe-server:ai-agent:request-client');

/**
 * The product a run entered through, as recorded on its `agent_operations` row
 * (`metadata.client`, written by `createOperation`). Undefined for a row from
 * before the field existed, which then counts as LobeHub.
 */
export const operationClient = (
  operation: { metadata?: unknown } | null | undefined,
): RequestClient | undefined => {
  const metadata = operation?.metadata;
  if (!metadata || typeof metadata !== 'object') return undefined;
  return parseRequestClient((metadata as Record<string, unknown>).client);
};

/**
 * Reads the source of an existing run so a run it starts (a sub-agent, a group
 * member, an approval continuation) keeps it. Best-effort: a missing or
 * unreadable row leaves the source unset.
 */
export const readOperationClient = async (
  operations: { findById: (operationId: string) => Promise<{ metadata?: unknown } | undefined> },
  operationId: string,
): Promise<RequestClient | undefined> => {
  try {
    return operationClient(await operations.findById(operationId));
  } catch (error) {
    log('failed to read the source of operation %s: %O', operationId, error);
    return undefined;
  }
};

/**
 * The app a Task was created from, which its runs carry. A person creating it records it on the
 * Task (`context.client`); an Agent's tool creating it records the run it came from
 * (`context.origin.operationId`), whose source is read here. Unset counts as LobeHub.
 */
export const readTaskClient = async (
  operations: Parameters<typeof readOperationClient>[0],
  context: TaskContext | null | undefined,
): Promise<RequestClient | undefined> => {
  const recorded = parseRequestClient(context?.client);
  const originOperationId = context?.origin?.operationId;
  if (recorded || !originOperationId) return recorded;
  return readOperationClient(operations, originOperationId);
};
