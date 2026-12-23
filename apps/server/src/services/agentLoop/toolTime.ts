import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { resolveToolTimeoutMs } from '@/server/modules/AgentRuntime/resolveToolTimeout';

/** Connected services can ask the user for input while they run, so their limit
 * belongs to the interaction and not to one execution. */
const interactive = new Set(['child', 'mcp', 'plugin']);

const parse = (argumentsJson?: string) => {
  try {
    return JSON.parse(argumentsJson || '{}');
  } catch {
    // The call fails before it runs.
  }
};

/** How long the tool itself may take: the value in the call, then the default of
 * the tool, both within the limits of the legacy runtime. */
export function toolTimeout(
  tool: Pick<ToolDefinition, 'apiName' | 'executor' | 'timeoutMs'>,
  argumentsJson?: string,
) {
  const defaultTimeoutMs = Number(tool.timeoutMs);
  if (interactive.has(tool.executor)) return defaultTimeoutMs;
  return resolveToolTimeoutMs({
    apiName: tool.apiName,
    args: parse(argumentsJson),
    manifest: { api: [{ defaultTimeoutMs, name: tool.apiName }] },
  });
}

const reportTime = 5000;

/** How long a call stays open once it starts. It includes the time to report a
 * timeout, because closing the call first would lose what the tool says. */
export const executionTime = (tool?: ToolDefinition, argumentsJson?: string) =>
  Math.max(60_000, tool ? toolTimeout(tool, argumentsJson) + reportTime : 0);
