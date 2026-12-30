import { createHash } from 'node:crypto';

import type { DeviceOwnerType } from '@lobechat/types';
import { decodeJwt } from 'jose';

import { issueToken } from '@/libs/oidc-provider/issueToken';

/**
 * Tickets for the Go gateway. The OIDC service signs them, or this server in a deployment without
 * it. The gateway only has the public keys, and each kind opens one thing (`go/pkg/verify/turn.go`).
 */

/** Longer than anyone needs to connect. A client asks for a new one before every attempt. */
const CONNECT = '5m';

interface Actor {
  userId: string;
  workspaceId?: string | null;
}

interface Target {
  deviceGrantRevision?: string;
  deviceId: string;
  deviceOwnerId?: string;
}

const deviceClaims = (actor: Actor, target: Target) => ({
  device_grant_revision: target.deviceGrantRevision,
  device_id: target.deviceId,
  device_owner_id: target.deviceOwnerId,
  device_workspace_id: actor.workspaceId ?? undefined,
});

/**
 * Lets a client follow what the user's own runs put out. With `run`, only this one, and only what
 * its user, a member of the workspace or the visitor of a share may see of it. It names nobody else.
 */
export const issueGatewayTicket = (
  userId: string,
  run?: { operationId: string; scope: 'owner' | 'visitor' | 'workspace' },
) =>
  issueToken('agent-runtime-browser', {
    claims: { operation_id: run?.operationId, view: run?.scope ?? 'owner' },
    expires: CONNECT,
    subject: userId,
  });

/**
 * Connects one canonical device by its globally unique `deviceId`, decoupled from
 * any workspace scope. `ownerType` + `ownerId` form the `owner_key` quota claim.
 */
export const issueCanonicalDeviceTicket = async (params: {
  deviceId: string;
  ownerId: string;
  ownerType: DeviceOwnerType;
  subject: string;
}) => {
  const token = await issueToken('agent-runtime-canonical-device', {
    claims: {
      device_id: params.deviceId,
      owner_key: `${params.ownerType}:${params.ownerId}`,
    },
    expires: CONNECT,
    subject: params.subject,
  });
  return { expiresAtMs: decodeJwt(token).exp! * 1000, token };
};

/** Connects one of the user's devices, or opens or reads one terminal on a device. */
export const issueDeviceTicket = async (
  actor: Actor,
  target: Omit<Target, 'deviceOwnerId'>,
  terminal?: { access: 'read' | 'write'; terminalId: string },
) => {
  const token = await issueToken(terminal ? 'agent-runtime-terminal' : 'agent-runtime-device', {
    claims: {
      ...deviceClaims(actor, target),
      ...(terminal && { access: terminal.access, terminal_id: terminal.terminalId }),
    },
    expires: CONNECT,
    subject: actor.userId,
  });
  return { expiresAtMs: decodeJwt(token).exp! * 1000, token };
};

/**
 * Lets this server send one request with exactly this body, once. The subject is always the
 * caller, even when a workspace grant opens the device of somebody else.
 */
export const issueRequestTicket = (actor: Actor, target: Target, body: string) =>
  issueToken('agent-runtime-terminal-rpc', {
    claims: {
      ...deviceClaims(actor, target),
      body_digest: createHash('sha256').update(body).digest('hex'),
    },
    expires: '30s',
    subject: actor.userId,
  });
