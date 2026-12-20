import { createHash, randomUUID } from 'node:crypto';

import { SignJWT } from 'jose';

import type { LoopDeployment } from './configuration';

/** Single-use gateway RPC proof. The subject is always the caller, even
 * when a workspace grant authorizes a separately enrolled device. */
export function deviceProof(
  config: LoopDeployment,
  method: 'terminal-rpc' | 'file-version',
  actor: { userId: string; workspaceId?: string | null },
  target: { deviceId: string; deviceOwnerId?: string; deviceGrantRevision?: string },
  body: string,
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    bodyDigest: createHash('sha256').update(body).digest('hex'),
    deviceId: target.deviceId,
    deviceOwnerId: target.deviceOwnerId,
    deviceGrantRevision: target.deviceGrantRevision,
    workspaceId: actor.workspaceId ?? undefined,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(actor.userId)
    .setIssuer('urn:lobehub:loop')
    .setAudience('urn:lobehub:loop:' + method)
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(randomUUID())
    .sign(new TextEncoder().encode(config.LOOP_GATEWAY_JWT_SECRET));
}
