import { TRPCError } from '@trpc/server';
import { and, eq, inArray } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { z } from 'zod';

import { isLoopDeploymentAllowed } from '@/business/server/agent-run/loopDeployment';
import { getServerDB } from '@/database/core/db-adaptor';
import { agents } from '@/database/schemas';
import { registerGoEngine } from '@/database/utils/agentEngine';
import { LoopRefusedError } from '@/server/services/agentLoop/admissionError';

const endpoint = z
  .url({ abort: true, protocol: /^https?$/ })
  .refine((input) => {
    const url = new URL(input);
    return !url.username && !url.password && !/[?#]/.test(input);
  })
  .transform((value) => value.replace(/\/+$/, ''));

const allowlist = z
  .string()
  .transform((s) => [
    ...new Set(
      s
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(z.string().max(128)).min(1).max(256))
  // An explicitly empty list closes configuration without disabling
  // admission, recovery or tickets for persistent bindings. Missing list
  // variables still count as incomplete service configuration.
  .or(z.literal('').transform(() => [] as string[]));
const secret = z.string().refine((s) => Buffer.byteLength(s) >= 32 && s.trim() === s);

const deploymentSchema = z
  .object({
    LOOP_ADMIN_TOKEN: secret.optional(),
    /** Where this server reaches the device gateway, when that is not where devices do. */
    LOOP_DEVICE_GATEWAY_INTERNAL_URL: endpoint.optional(),
    LOOP_DEVICE_GATEWAY_URL: endpoint.optional(),
    LOOP_DEVICE_RECEIPT_TOKEN: secret.optional(),
    LOOP_DEVICE_GRANT_TOKEN: secret.optional(),
    LOOP_DEPLOYMENT_ID: z.string().regex(/^[\w-]{1,80}$/),
    LOOP_ENABLED_AGENTS: allowlist,
    LOOP_ENABLED_USERS: allowlist,
    LOOP_GATEWAY_JWT_SECRET: secret,
    LOOP_GATEWAY_URL: endpoint,
    LOOP_SERVICE_TOKEN: secret,
    LOOP_WORKER_URL: endpoint,
  })
  .refine((env) => {
    const secrets = [
      env.LOOP_GATEWAY_JWT_SECRET,
      env.LOOP_SERVICE_TOKEN,
      env.LOOP_DEVICE_RECEIPT_TOKEN,
      env.LOOP_DEVICE_GRANT_TOKEN,
      env.LOOP_ADMIN_TOKEN,
    ].filter(Boolean);
    return new Set(secrets).size === secrets.length;
  });

/** Who may call this server's port for internal calls, by token. */
const internalCallers = ({ INTERNAL_RPC_TOKENS = '' }: Record<string, string | undefined>) =>
  new Map(
    INTERNAL_RPC_TOKENS.split(',').map((pair) => {
      const [name, ...token] = pair.trim().split('=');
      return [token.join('='), name];
    }),
  );

// Read access can be provisioned before Go admission. Never make the DC
// credential a substitute for an execution, administrative or device grant.
export function traceReadService(env: Record<string, string | undefined> = process.env) {
  const token = secret.safeParse(env.LOOP_TRACE_READ_TOKEN);
  const deploymentId = deploymentSchema.shape.LOOP_DEPLOYMENT_ID.safeParse(env.LOOP_DEPLOYMENT_ID);
  if (
    !token.success ||
    !deploymentId.success ||
    [
      env.LOOP_GATEWAY_JWT_SECRET,
      env.LOOP_ADMIN_TOKEN,
      env.LOOP_SERVICE_TOKEN,
      env.LOOP_DEVICE_RECEIPT_TOKEN,
      env.LOOP_DEVICE_GRANT_TOKEN,
      env.DEVICE_GATEWAY_SERVICE_TOKEN,
      env.LOOP_GATEWAY_ADMIN_TOKEN,
      env.AGENT_GATEWAY_SERVICE_TOKEN,
      ...internalCallers(env).keys(),
    ].includes(token.data)
  )
    return;
  return { token: token.data, deploymentId: deploymentId.data };
}

export type LoopDeployment = z.infer<typeof deploymentSchema>;

/**
 * A deployment owns its own pending turns even on a shared database.
 * Partial configuration cannot activate a listener, admit a turn or issue a ticket.
 */
export function readLoopDeployment(env: Record<string, string | undefined> = process.env) {
  if (!env.LOOP_DEPLOYMENT_ID || !isLoopDeploymentAllowed(env.APP_URL)) return;
  const result = deploymentSchema.safeParse(env);
  // A shared callback cannot tell a legacy sender from the Go gateway
  // if both have been provisioned with the same secret.
  if (
    result.success &&
    result.data.LOOP_DEVICE_RECEIPT_TOKEN &&
    result.data.LOOP_DEVICE_RECEIPT_TOKEN === env.DEVICE_GATEWAY_SERVICE_TOKEN
  )
    return;
  if (!result.success) return;

  // The engine calls back on that port. Without it turns would start whose tools have nobody to run
  // them.
  const callers = internalCallers(env);
  const answers = env.INTERNAL_RPC_PORT?.trim() && [...callers.values()].includes('loop');
  return answers && !callers.has(result.data.LOOP_SERVICE_TOKEN) ? result.data : undefined;
}

// An agent's preference for new topics counts only where the Go engine is there to run them.
registerGoEngine(() => !!readLoopDeployment());

/**
 * The Go gateway serves the devices of a deployment that has no other device gateway. When both
 * are set, devices connect to `DEVICE_GATEWAY_URL` only, and both engines reach them there.
 */
export function goServesDevices(env: Record<string, string | undefined> = process.env) {
  if (env.DEVICE_GATEWAY_URL?.trim()) return;
  const deployment = readLoopDeployment(env);
  if (!deployment?.LOOP_DEVICE_RECEIPT_TOKEN) return;
  return deployment.LOOP_DEVICE_GATEWAY_URL;
}

export function requireLoopUser(userId: string, deployment = readLoopDeployment()) {
  if (!deployment?.LOOP_ENABLED_USERS.includes(userId)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'The requested agent engine is unavailable.',
    });
  }
  return deployment;
}

export function requireLoopConfiguration(userId: string, agentId: string) {
  const deployment = requireLoopUser(userId);
  if (!deployment.LOOP_ENABLED_AGENTS.includes(agentId)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'This agent is not enabled for Go execution.',
    });
  }
}

/** A persisted topic is owned by its selected engine across Lab and user changes. */
export function requireLoopDeployment(deployment = readLoopDeployment()) {
  if (!deployment) throw new LoopRefusedError('This conversation requires the Go agent gateway.');
  return deployment;
}

/** Never send the deployment object or the complete allowlists to the browser. */
export async function getLoopClientConfig(userId?: string, deployment = readLoopDeployment()) {
  if (!userId || !deployment) return {};
  if (!deployment.LOOP_ENABLED_USERS.includes(userId) || !deployment.LOOP_ENABLED_AGENTS.length)
    return { goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL, goAgentGatewayAgentIds: [] };

  const db = await getServerDB();
  const available = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.userId, userId), inArray(agents.id, deployment.LOOP_ENABLED_AGENTS)));
  return {
    goAgentGatewayAgentIds: available.map(({ id }) => id),
    goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL,
  };
}

export async function issueLoopGatewayTicket(
  userId: string,
  deployment?: LoopDeployment,
  projection?: { operationId: string; scope: string },
) {
  const config = requireLoopDeployment(deployment);
  return new SignJWT(projection ?? {})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('urn:lobehub:loop')
    .setAudience('urn:lobehub:loop:gateway')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.LOOP_GATEWAY_JWT_SECRET));
}
