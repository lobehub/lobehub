import { TRPCError } from '@trpc/server';
import debug from 'debug';
import type { Context } from 'hono';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { getAgentRuntimeRedisClient } from '@/server/modules/AgentRuntime/redis';
import { takeResult } from '@/server/services/goAgentRuntime/turn/deviceResult';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { turnServices } from '@/server/services/goAgentRuntime/turn/services';

const log = debug('lobe-server:agent:tool-result');

const TOOL_RESULT_TTL_SECONDS = 120;

const ToolResultBodySchema = z.object({
  content: z.string().nullable(),
  error: z
    .object({
      /** Structured diagnostics (error codes, upstream status); persisted as `pluginError.body`. */
      body: z.any().optional(),
      message: z.string(),
      type: z.string().optional(),
    })
    .optional(),
  /**
   * Wall time the tool took on the DEVICE, by its own clock. `z.object` strips
   * unknown keys, so this has to be declared to survive at all — and it is
   * optional because it only arrives when both the device and the gateway are
   * new enough to send it.
   */
  executionTimeMs: z.number().nonnegative().optional(),
  /** Decides which engine waits for the result. Absent from older gateways. */
  operationId: z.string().optional(),
  state: z.record(z.string(), z.any()).optional(),
  success: z.boolean(),
  toolCallId: z.string().min(1),
});

/**
 * Receive a tool execution result from agent-gateway, originating from a
 * client that executed a server-dispatched `tool_execute`. The result is
 * LPUSH'd into a per-toolCallId list so the server-side agent loop's BLPOP
 * can wake up and continue.
 *
 * Auth: `serviceTokenAuth` on the route (gateway is the only trusted caller).
 * Idempotency is not required — BLPOP pops the first available value;
 * duplicates sit under TTL until they expire.
 */
export async function toolResult(c: Context): Promise<Response> {
  let parsed;
  try {
    const body = await c.req.json();
    parsed = ToolResultBodySchema.safeParse(body);
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }

  if (!parsed.success) {
    return c.json({ error: 'Invalid body', issues: parsed.error.issues }, 400);
  }

  const { operationId, ...result } = parsed.data;
  if (isTurn(operationId)) {
    try {
      const taken = await takeResult(turnServices(await getServerDB()), operationId, result);
      return taken ? c.body(null, 204) : c.json({ error: 'Unknown tool call' }, 404);
    } catch (error) {
      if (error instanceof TRPCError) return c.json({ error: 'Unknown operation' }, 404);
      console.error('[agent/tool-result] delivery failed:', error);
      return c.json({ error: 'Delivery failed' }, 503);
    }
  }

  const redis = getAgentRuntimeRedisClient();
  if (!redis) {
    log('Redis is not available');
    return c.json({ error: 'Redis unavailable' }, 503);
  }

  const { toolCallId } = result;
  const key = `tool_result:${toolCallId}`;

  try {
    await redis
      .pipeline()
      .lpush(key, JSON.stringify(result))
      .expire(key, TOOL_RESULT_TTL_SECONDS)
      .exec();
    log('Persisted tool result for %s (success=%s)', toolCallId, result.success);
  } catch (error) {
    log('Failed to LPUSH tool result for %s: %O', toolCallId, error);
    return c.json({ error: 'Redis write failed' }, 503);
  }

  return c.body(null, 204);
}
