import { SignJWT } from 'jose';
import { z } from 'zod';

import { isLoopDeploymentAllowed } from '@/business/server/agent-run/loopDeployment';
import { LoopRefusedError } from '@/server/services/agentLoop/admissionError';

const endpoint = z
  .url({ abort: true, protocol: /^https?$/ })
  .refine((input) => {
    const url = new URL(input);
    return !url.username && !url.password && !/[?#]/.test(input);
  })
  .transform((value) => value.replace(/\/+$/, ''));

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
    LOOP_GATEWAY_JWT_SECRET: secret,
    /**
     * Where clients follow turns. They go through the agent gateway they already use, which is
     * bridged to Go, unless a deployment lets them reach the Go gateway itself.
     */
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
  const result = deploymentSchema.safeParse({
    ...env,
    LOOP_GATEWAY_URL: env.LOOP_GATEWAY_URL || env.AGENT_GATEWAY_URL,
  });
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

/** A persisted topic is owned by its selected engine across Lab and user changes. */
export function requireLoopDeployment(deployment = readLoopDeployment()) {
  if (!deployment)
    throw new LoopRefusedError(
      'This conversation uses the new agent engine, which is not available on this server.',
    );
  return deployment;
}

/** What the browser is told. Never send the deployment object itself. */
export function getLoopClientConfig(userId?: string, deployment = readLoopDeployment()) {
  if (!userId || !deployment) return {};
  return { goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL };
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
