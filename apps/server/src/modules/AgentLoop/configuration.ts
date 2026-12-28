import { SignJWT } from 'jose';
import { z } from 'zod';

import { registerGoEngine } from '@/database/utils/agentEngine';
import { LoopRefusedError } from '@/server/services/agentLoop/admissionError';

const endpoint = z
  .url({ abort: true, protocol: /^https?$/ })
  .refine((input) => {
    const url = new URL(input);
    return !url.username && !url.password && !/[?#]/.test(input);
  })
  .transform((value) => value.replace(/\/+$/, ''));

const secret = z.string().refine((s) => Buffer.byteLength(s) >= 32 && s.trim() === s);

const deploymentSchema = z.object({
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

const separateSecrets = [
  'LOOP_GATEWAY_JWT_SECRET',
  'LOOP_SERVICE_TOKEN',
  'LOOP_DEVICE_RECEIPT_TOKEN',
  'LOOP_DEVICE_GRANT_TOKEN',
  'LOOP_ADMIN_TOKEN',
] as const;

/**
 * The deployment this server describes, or the variables that keep it off. They are named without
 * their values, which are secrets.
 *
 * A deployment owns its own pending turns even on a shared database. Partial configuration cannot
 * activate a listener, admit a turn or issue a ticket.
 */
export function checkLoopDeployment(env: Record<string, string | undefined>): {
  deployment?: LoopDeployment;
  problems: string[];
} {
  const result = deploymentSchema.safeParse({
    ...env,
    LOOP_GATEWAY_URL: env.LOOP_GATEWAY_URL || env.AGENT_GATEWAY_URL,
  });
  const problems = new Set(result.error?.issues.map(({ path }) => String(path[0])));
  for (const name of separateSecrets) {
    const isReused = separateSecrets.some((other) => other !== name && env[other] === env[name]);
    if (env[name] && isReused) problems.add(name);
  }
  // A shared callback cannot tell a legacy sender from the Go gateway
  // if both have been provisioned with the same secret.
  if (
    env.LOOP_DEVICE_RECEIPT_TOKEN &&
    env.LOOP_DEVICE_RECEIPT_TOKEN === env.DEVICE_GATEWAY_SERVICE_TOKEN
  )
    problems.add('LOOP_DEVICE_RECEIPT_TOKEN');

  // The engine calls back on that port. Without it turns would start whose tools have nobody to run
  // them.
  if (!env.INTERNAL_RPC_PORT?.trim()) problems.add('INTERNAL_RPC_PORT');
  const callers = internalCallers(env);
  if (![...callers.values()].includes('loop')) problems.add('INTERNAL_RPC_TOKENS');
  if (env.LOOP_SERVICE_TOKEN && callers.has(env.LOOP_SERVICE_TOKEN))
    problems.add('LOOP_SERVICE_TOKEN');
  return {
    deployment: problems.size ? undefined : result.data,
    problems: [...problems].sort(),
  };
}

/**
 * The Go engine this server uses. `LOOP_WORKER_URL` turns it on. Without it, and with settings that
 * are not complete, every conversation runs on the previous engine.
 */
export const readLoopDeployment = (env: Record<string, string | undefined> = process.env) =>
  env.LOOP_WORKER_URL?.trim() ? checkLoopDeployment(env).deployment : undefined;

/** Says at the start why a server that names a worker does not use it. */
export function reportLoopConfiguration(env: Record<string, string | undefined> = process.env) {
  if (!env.LOOP_WORKER_URL?.trim()) return;
  const { problems } = checkLoopDeployment(env);
  if (problems.length)
    console.error(
      `[AgentLoop] LOOP_WORKER_URL is set, but the Go engine stays off. Missing or invalid: ${problems.join(', ')}`,
    );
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

/** For what only the Go engine does. */
export function requireLoopDeployment(deployment = readLoopDeployment()) {
  if (!deployment)
    throw new LoopRefusedError(
      'This conversation uses the new agent engine, which is not available on this server.',
    );
  return deployment;
}

/** What the browser is told. Never send the deployment object itself. */
export const getLoopClientConfig = (userId?: string, deployment = readLoopDeployment()) =>
  userId && deployment ? { goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL } : {};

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
