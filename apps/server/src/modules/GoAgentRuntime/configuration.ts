import { z } from 'zod';

import { registerGoEngine } from '@/database/utils/agentEngine';
import { GoAgentRuntimeRefusedError } from '@/server/services/goAgentRuntime/admissionError';

import { DEFAULT_DEPLOYMENT_ID } from './deploymentId';

const endpoint = z
  .url({ abort: true, protocol: /^https?$/ })
  .refine((input) => {
    const url = new URL(input);
    return !url.username && !url.password && !/[?#]/.test(input);
  })
  .transform((value) => value.replace(/\/+$/, ''));

const secret = z.string().refine((s) => Buffer.byteLength(s) >= 32 && s.trim() === s);

const deploymentSchema = z.object({
  AGENT_RUNTIME_ADMIN_TOKEN: secret.optional(),
  /** Only set where several deployments share a Redis or a database. */
  AGENT_RUNTIME_DEPLOYMENT_ID: z
    .string()
    .regex(/^[\w-]{0,80}$/)
    .default('')
    .transform((id) => id || DEFAULT_DEPLOYMENT_ID),
  /** Where this server reaches the device gateway, when that is not where devices do. */
  AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL: endpoint.optional(),
  AGENT_RUNTIME_DEVICE_GATEWAY_URL: endpoint.optional(),
  AGENT_RUNTIME_DEVICE_GRANT_TOKEN: secret.optional(),
  AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: secret.optional(),
  /**
   * Where clients follow turns. They go through the agent gateway they already use, which is
   * bridged to Go, unless a deployment lets them reach the Go gateway itself.
   */
  AGENT_RUNTIME_GATEWAY_URL: endpoint,
  /** Not needed for a worker that is shown a certificate. */
  AGENT_RUNTIME_SERVICE_TOKEN: secret.optional(),
  AGENT_RUNTIME_WORKER_URL: endpoint,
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
  const token = secret.safeParse(env.AGENT_RUNTIME_TRACE_READ_TOKEN);
  const deploymentId = deploymentSchema.shape.AGENT_RUNTIME_DEPLOYMENT_ID.safeParse(
    env.AGENT_RUNTIME_DEPLOYMENT_ID,
  );
  if (
    !token.success ||
    !deploymentId.success ||
    [
      env.AGENT_RUNTIME_ADMIN_TOKEN,
      env.AGENT_RUNTIME_SERVICE_TOKEN,
      env.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN,
      env.AGENT_RUNTIME_DEVICE_GRANT_TOKEN,
      env.DEVICE_GATEWAY_SERVICE_TOKEN,
      env.AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN,
      env.AGENT_GATEWAY_SERVICE_TOKEN,
      ...internalCallers(env).keys(),
    ].includes(token.data)
  )
    return;
  return { token: token.data, deploymentId: deploymentId.data };
}

export type GoAgentRuntimeDeployment = z.infer<typeof deploymentSchema>;

const separateSecrets = [
  'AGENT_RUNTIME_SERVICE_TOKEN',
  'AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN',
  'AGENT_RUNTIME_DEVICE_GRANT_TOKEN',
  'AGENT_RUNTIME_ADMIN_TOKEN',
] as const;

/**
 * The deployment this server describes, or the variables that keep it off. They are named without
 * their values, which are secrets.
 *
 * A deployment owns its own pending turns even on a shared database. Partial configuration cannot
 * activate a listener, admit a turn or issue a ticket.
 */
export function checkGoAgentRuntimeDeployment(env: Record<string, string | undefined>): {
  deployment?: GoAgentRuntimeDeployment;
  problems: string[];
} {
  const result = deploymentSchema.safeParse({
    ...env,
    AGENT_RUNTIME_GATEWAY_URL: env.AGENT_RUNTIME_GATEWAY_URL || env.AGENT_GATEWAY_URL,
    AGENT_RUNTIME_SERVICE_TOKEN: env.AGENT_RUNTIME_SERVICE_TOKEN || undefined,
  });
  const problems = new Set(result.error?.issues.map(({ path }) => String(path[0])));
  for (const name of separateSecrets) {
    const isReused = separateSecrets.some((other) => other !== name && env[other] === env[name]);
    if (env[name] && isReused) problems.add(name);
  }
  // A shared callback cannot tell a legacy sender from the Go gateway
  // if both have been provisioned with the same secret.
  if (
    env.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN &&
    env.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN === env.DEVICE_GATEWAY_SERVICE_TOKEN
  )
    problems.add('AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN');

  // Nobody could connect to the gateway: the OIDC service signs its tickets, or this server.
  if (!env.OIDC_SERVICE_URL?.trim() && !env.JWKS_KEY?.trim()) problems.add('JWKS_KEY');

  const callers = internalCallers(env);
  const hasCertificate = !!env.INTERNAL_TLS_DIR?.trim();
  // The address of the worker decides what it is shown.
  if (
    !env.AGENT_RUNTIME_SERVICE_TOKEN &&
    !(hasCertificate && /^https:/i.test(env.AGENT_RUNTIME_WORKER_URL ?? ''))
  )
    problems.add('AGENT_RUNTIME_SERVICE_TOKEN');
  // The engine calls back on the port for certificates, or on this one. Without either, turns would
  // start whose tools have nobody to run them.
  if (!hasCertificate) {
    if (!env.INTERNAL_RPC_PORT?.trim()) problems.add('INTERNAL_RPC_PORT');
    if (![...callers.values()].includes('agent-runtime')) problems.add('INTERNAL_RPC_TOKENS');
  }
  if (env.AGENT_RUNTIME_SERVICE_TOKEN && callers.has(env.AGENT_RUNTIME_SERVICE_TOKEN))
    problems.add('AGENT_RUNTIME_SERVICE_TOKEN');
  return {
    deployment: problems.size ? undefined : result.data,
    problems: [...problems].sort(),
  };
}

/**
 * The Go engine this server uses. `AGENT_RUNTIME_WORKER_URL` turns it on. Without it, and with
 * settings that are not complete, every conversation runs on the previous engine.
 */
export const readGoAgentRuntimeDeployment = (
  env: Record<string, string | undefined> = process.env,
) =>
  env.AGENT_RUNTIME_WORKER_URL?.trim() ? checkGoAgentRuntimeDeployment(env).deployment : undefined;

/** Says at the start why a server that names a worker does not use it. */
export function reportGoAgentRuntimeConfiguration(
  env: Record<string, string | undefined> = process.env,
) {
  if (!env.AGENT_RUNTIME_WORKER_URL?.trim()) return;
  const { problems } = checkGoAgentRuntimeDeployment(env);
  if (problems.length)
    console.error(
      `[GoAgentRuntime] AGENT_RUNTIME_WORKER_URL is set, but the Go engine stays off. Missing or invalid: ${problems.join(', ')}`,
    );
}

// An agent's preference for new topics counts only where the Go engine is there to run them.
registerGoEngine(() => !!readGoAgentRuntimeDeployment());

/**
 * The Go gateway serves the devices of a deployment that has no other device gateway. When both
 * are set, devices connect to `DEVICE_GATEWAY_URL` only, and both engines reach them there.
 */
export function goServesDevices(env: Record<string, string | undefined> = process.env) {
  if (env.DEVICE_GATEWAY_URL?.trim()) return;
  const deployment = readGoAgentRuntimeDeployment(env);
  if (!deployment?.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN) return;
  return deployment.AGENT_RUNTIME_DEVICE_GATEWAY_URL;
}

/** For what only the Go engine does. */
export function requireGoAgentRuntimeDeployment(deployment = readGoAgentRuntimeDeployment()) {
  if (!deployment)
    throw new GoAgentRuntimeRefusedError(
      'This conversation uses the new agent engine, which is not available on this server.',
    );
  return deployment;
}

/** What the browser is told. Never send the deployment object itself. */
export const getGoAgentRuntimeClientConfig = (
  userId?: string,
  deployment = readGoAgentRuntimeDeployment(),
) => (userId && deployment ? { goAgentGatewayUrl: deployment.AGENT_RUNTIME_GATEWAY_URL } : {});
