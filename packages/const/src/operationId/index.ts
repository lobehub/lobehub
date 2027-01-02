/**
 * The ID of a run on the server says when it started, for which agent and in
 * which topic. The Go engine marks the last part, because its gateways have
 * nothing but the ID to tell the engine by:
 *
 * - previous engine: `op_<ms>_<agentId>_<topicId>_<8 letters or digits>`
 * - Go engine: `op_<ms>_<agentId>_<topicId>_go_<hex digest of its command>`
 *
 * Agent and topic IDs may contain the mark, so only the whole form counts.
 * TypeScript, Go, SQL and the two gateway workers use the same expression, and
 * `cases.json` tests all of them. `[!-~]` is every visible ASCII character:
 * the languages disagree on what `\S` is.
 */
export const GO_OPERATION_PATTERN = '^op_[0-9]{13}_[!-~]+_go_[0-9a-f]{16,64}$';

const goOperation = new RegExp(GO_OPERATION_PATTERN);

/** Whether the Go engine runs this operation. */
export function isGoOperation(operationId: string): boolean;
export function isGoOperation(operationId: string | null | undefined): operationId is string;
export function isGoOperation(operationId: string | null | undefined) {
  return !!operationId && goOperation.test(operationId);
}

export interface GoOperationParts {
  agentId: string;
  /** When the run was accepted, as epoch milliseconds. */
  at: number;
  /** Identifies the command, so that repeating it finds the same run. */
  digest: string;
  topicId: string;
}

export const goOperationId = ({ agentId, at, digest, topicId }: GoOperationParts) => {
  const id = `op_${at}_${agentId}_${topicId}_go_${digest}`;
  // Nobody would know the engine of such a run.
  if (!isGoOperation(id)) throw new Error(`Not an operation ID of the Go engine: ${id}`);
  return id;
};
