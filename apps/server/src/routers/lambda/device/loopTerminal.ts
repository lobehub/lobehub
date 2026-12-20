import { createHash, randomUUID } from 'node:crypto';

import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';
import { TRPCError } from '@trpc/server';
import { SignJWT } from 'jose';
import { z } from 'zod';

import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { workspaceDeviceGrant } from '@/server/services/agentLoop/workspaceDevice';

import { assertDeviceExecAllowed } from './guards';

const client = z.enum(['cli', 'desktop']);
const id = z.string().startsWith('pty_').max(256);
const dimension = z.int().min(1).max(1000);
const size = { cols: dimension, rows: dimension };
const cwd = z.string().refine((s) => Buffer.byteLength(s) <= 4096 && !s.includes('\0'));
const requests = {
  closeTerminal: z.object({ id }),
  createTerminalSession: z.object({ ...size, cwd: cwd.optional() }),
  readTerminal: z.object({ cursor: z.int().nonnegative(), id }),
  resizeTerminal: z.object({ ...size, id }),
  writeTerminal: z.object({ data: z.base64().max(65_536), id }),
};

const empty = z.unknown().transform(() => undefined);
const results = {
  closeTerminal: z.object({ closed: z.boolean() }),
  createTerminalSession: z.object({
    client: client.optional(),
    cwd,
    id,
    pid: z.int(),
    shell: z.string(),
  }),
  readTerminal: z.object({
    chunk: z.base64(),
    exitCode: z.int().optional(),
    exited: z.boolean(),
    nextCursor: z.int().nonnegative(),
  }),
  resizeTerminal: empty,
  writeTerminal: empty,
};
type Method = keyof typeof requests;
type Exec = Parameters<typeof assertDeviceExecAllowed>;
type Reply<M extends Method> = z.output<(typeof results)[M]>;

const envelope = z.object({ data: z.unknown().optional(), success: z.boolean() });

function terminalError(status: number) {
  if (status === 401 || status === 403) return new TRPCError({ code: 'FORBIDDEN' });
  if (status === 409) return new TRPCError({ code: 'CONFLICT' });
  if ([404, 405, 410, 412, 503].includes(status))
    return new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The Go device or terminal is unavailable.',
    });
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'The Go device gateway could not confirm this terminal request.',
  });
}

/** A PTY can execute arbitrary commands. Every call, including a read, is
 * checked against the current enrollment and receives a single-use proof for
 * its exact bytes. Never replay a write or fail over to another gateway. */
export async function relayLoopTerminal<M extends Method>(
  ctx: Exec[0],
  checked: Exec[2],
  method: M,
  input: z.input<(typeof requests)[M]> & { client?: z.infer<typeof client>; deviceId: string },
): Promise<Reply<M>> {
  const params = requests[method].safeParse(input);
  if (!params.success || (method === 'createTerminalSession' && input.client))
    throw new TRPCError({ code: 'BAD_REQUEST' });
  const config = requireLoopDeployment();
  if (!config.LOOP_DEVICE_GATEWAY_URL || !config.LOOP_DEVICE_RECEIPT_TOKEN)
    throw terminalError(412);

  const { deviceId } = input;
  const device = ctx.workspaceId ? checked : await ctx.deviceModel.findPersonalByDeviceId(deviceId);
  if (
    !device ||
    device.deviceId !== deviceId ||
    (device.workspaceId ?? undefined) !== ctx.workspaceId
  )
    throw new TRPCError({ code: 'NOT_FOUND' });
  if (ctx.workspaceId && (!ctx.workspaceRole || ctx.workspaceRole === 'viewer'))
    throw terminalError(403);
  await assertDeviceExecAllowed(ctx, deviceId, checked);
  let grant;
  if (ctx.userId !== device.userId) {
    if (!ctx.workspaceId || !config.LOOP_DEVICE_GRANT_TOKEN) throw terminalError(403);
    grant = await workspaceDeviceGrant(ctx.serverDB, ctx, deviceId);
    if (!grant || grant.deviceOwnerId !== device.userId) throw terminalError(403);
  }

  const body = JSON.stringify({ method, params: params.data, client: input.client });
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    ...grant,
    bodyDigest: createHash('sha256').update(body).digest('hex'),
    deviceId,
    workspaceId: ctx.workspaceId,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(ctx.userId)
    .setIssuer('urn:lobehub:loop')
    .setAudience('urn:lobehub:loop:terminal-rpc')
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(randomUUID())
    .sign(new TextEncoder().encode(config.LOOP_GATEWAY_JWT_SECRET));

  try {
    // Deployment URLs are validated HTTP(S) service roots, never caller input.
    const response = await fetch(config.LOOP_DEVICE_GATEWAY_URL + '/loop/v1/terminal-rpc', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw terminalError(response.status);
    }
    const bytes = await readBlobWithLimit(response, 2 * 1024 * 1024, 'loopTerminalRpc');
    const reply = envelope.parse(JSON.parse(await bytes.text()));
    if (!reply.success) throw terminalError(412);
    return results[method].parse(reply.data) as Reply<M>;
  } catch (error) {
    // Gateway errors and schema failures can contain command text or output.
    throw error instanceof TRPCError ? error : terminalError(500);
  }
}
