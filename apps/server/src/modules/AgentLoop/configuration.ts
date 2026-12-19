import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { isLoopDeploymentAllowed } from '@/business/server/agent-run/loopDeployment';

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
  .pipe(z.array(z.string().max(128)).min(1).max(256));
const secret = z.string().refine((s) => Buffer.byteLength(s) >= 32 && s.trim() === s);

const deploymentSchema = z
  .object({
    LOOP_DEPLOYMENT_ID: z.string().regex(/^[\w-]{1,80}$/),
    LOOP_ENABLED_AGENTS: allowlist,
    LOOP_ENABLED_USERS: allowlist,
    LOOP_GATEWAY_JWT_SECRET: secret,
    LOOP_GATEWAY_URL: endpoint,
    LOOP_SERVICE_TOKEN: secret,
    LOOP_WORKER_URL: endpoint,
  })
  .refine((env) => env.LOOP_GATEWAY_JWT_SECRET !== env.LOOP_SERVICE_TOKEN);

export type LoopDeployment = z.infer<typeof deploymentSchema>;

/**
 * A deployment owns its own pending turns even on a shared database.
 * Partial configuration cannot activate a listener, admit a turn or issue a ticket.
 */
export function readLoopDeployment(env: Record<string, string | undefined> = process.env) {
  if (!env.LOOP_DEPLOYMENT_ID || !isLoopDeploymentAllowed(env.APP_URL)) return;
  const result = deploymentSchema.safeParse(env);
  return result.success ? result.data : undefined;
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

/** Never send the deployment object or the complete allowlists to the browser. */
export async function getLoopClientConfig(userId?: string, deployment = readLoopDeployment()) {
  if (!userId || !deployment?.LOOP_ENABLED_USERS.includes(userId)) return {};

  const [{ getServerDB }, { agents }, { eq, and, inArray, isNull }] = await Promise.all([
    import('@/database/core/db-adaptor'),
    import('@/database/schemas'),
    import('drizzle-orm'),
  ]);
  const db = await getServerDB();
  const available = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.userId, userId),
        isNull(agents.workspaceId),
        inArray(agents.id, deployment.LOOP_ENABLED_AGENTS),
      ),
    );
  return {
    goAgentGatewayAgentIds: available.map(({ id }) => id),
    goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL,
  };
}

export async function issueLoopGatewayTicket(userId: string, deployment?: LoopDeployment) {
  const config = requireLoopUser(userId, deployment);
  const { SignJWT } = await import('jose');
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('urn:lobehub:loop')
    .setAudience('urn:lobehub:loop:gateway')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.LOOP_GATEWAY_JWT_SECRET));
}
