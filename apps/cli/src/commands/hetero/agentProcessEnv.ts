/**
 * Extra env for the spawned agent process.
 *
 * In server-ingest mode the run's operation and conversation arrive as CLI
 * arguments, not env, so the agent's own shell could not name them. Commands it
 * runs on behalf of this conversation — `lh goal create --conversation` for
 * `/goal`, evidence ingests — read `LOBEHUB_OPERATION_ID` / `LOBEHUB_TOPIC_ID`,
 * so they are echoed into the child. A standalone run has no server identity
 * and passes none.
 */
export const buildAgentProcessEnv = ({
  operationId,
  pathEnv,
  topicId,
}: {
  operationId?: string;
  pathEnv?: string;
  topicId?: string;
}): Record<string, string> | undefined => {
  const env: Record<string, string> = {
    ...(pathEnv ? { PATH: pathEnv } : {}),
    ...(operationId ? { LOBEHUB_OPERATION_ID: operationId } : {}),
    ...(topicId ? { LOBEHUB_TOPIC_ID: topicId } : {}),
  };
  return Object.keys(env).length > 0 ? env : undefined;
};
