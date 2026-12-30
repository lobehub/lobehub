import { randomUUID } from 'node:crypto';

import { requestGoGatewayTicket } from '@lobechat/device-gateway-client';
import { delay } from 'es-toolkit';
import { decodeJwt } from 'jose';

import { isMissingProcedure } from '../utils/error';
import {
  getDeviceExecRequest,
  mintDeviceExecToken,
  mintWorkspaceConnectToken,
  requestDeviceExec,
} from './register';

type Auth = { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' };

/** How long `lh device exec` waits for a device manager to approve a request. */
export const EXEC_APPROVAL_TIMEOUT_MS = 10 * 60_000;
const EXEC_APPROVAL_POLL_MS = 3000;

/** Whether `token` is a JWT whose `workspace_id` claim already names `workspaceId`. */
function carriesWorkspaceClaim(token: string, workspaceId: string): boolean {
  try {
    return decodeJwt(token).workspace_id === workspaceId;
  } catch {
    return false;
  }
}

/** The server refused the ticket because the caller holds no exec grant on the device. */
export const needsExecApproval = (error: unknown): boolean => {
  const message = (error as { message?: unknown })?.message;
  return typeof message === 'string' && message.includes('needs approval');
};

/**
 * Older servers rejected personal `mintDeviceExecToken` calls with BAD_REQUEST
 * before personal single-device exec tokens and cross-workspace direct exec
 * were added. Only that specific compatibility response falls back to the
 * caller's login token.
 */
const isLegacyPersonalExecUnsupported = (error: unknown): boolean => {
  if (isMissingProcedure(error)) return true;
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  const message = (error as { message?: unknown } | null)?.message;
  return (
    code === 'BAD_REQUEST' &&
    typeof message === 'string' &&
    message.includes('only needed for a workspace device')
  );
};

/**
 * Extract `workspace_id` from a server-minted `device-exec` JWT when personal
 * direct exec resolved to a workspace device.
 */
export const workspaceIdFromDeviceExecToken = (token: string): string | undefined => {
  try {
    const claims = decodeJwt(token);
    if (
      claims.purpose === 'device-exec' &&
      typeof claims.workspace_id === 'string' &&
      claims.workspace_id.length > 0
    ) {
      return claims.workspace_id;
    }
  } catch {
    // Non-JWT or opaque token.
  }
  return undefined;
};

interface ApprovalOptions {
  /** Shown to the approver: what the caller wants to run. */
  command?: string;
  /** Status lines; they go to stderr so a command's own output stays clean. */
  onStatus?: (line: string) => void;
  /** Stops waiting for a decision (the bridged session it was for has ended). */
  signal?: AbortSignal;
  /** `false` fails right away instead of asking and waiting. */
  wait?: boolean;
}

const writeStatus = (line: string) => process.stderr.write(`${line}\n`);

/**
 * Ask the device's managers for exec and wait for the decision. Resolves once
 * approved; rejects when the request is turned down, withdrawn, or not
 * decided within {@link EXEC_APPROVAL_TIMEOUT_MS} (it then stays open, so a
 * later run passes as soon as it is approved).
 */
async function awaitExecApproval(
  auth: Auth,
  workspaceId: string,
  deviceId: string,
  { command, onStatus = writeStatus, signal }: ApprovalOptions,
): Promise<{ recheck?: string }> {
  const asked = await requestDeviceExec(auth, workspaceId, deviceId, command);
  if (asked.status === 'approved') return {};
  signal?.throwIfAborted();

  const approver = asked.approver?.name || 'the device owner';
  onStatus(
    `Running commands on this device needs approval. Asked ${approver}; waiting up to ${
      EXEC_APPROVAL_TIMEOUT_MS / 60_000
    } minutes (Ctrl-C to stop)…`,
  );

  const deadline = Date.now() + EXEC_APPROVAL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await delay(EXEC_APPROVAL_POLL_MS, { signal });
    const { status } = await getDeviceExecRequest(auth, workspaceId, deviceId, asked.requestId);
    signal?.throwIfAborted();
    if (status === 'approved') {
      onStatus(`${approver} approved. Running the command.`);
      return {};
    }
    if (status === 'rejected') throw new Error(`${approver} turned down the request.`);
    // Withdrawn or ended: a manager may have granted access another way meanwhile, so let the
    // caller mint again and fail only if that is refused too.
    if (status !== 'pending') return { recheck: status };
  }
  throw new Error(
    `No decision from ${approver} within ${
      EXEC_APPROVAL_TIMEOUT_MS / 60_000
    } minutes. The request stays open; run the command again once it is approved.`,
  );
}

/**
 * The bearer token for the device gateway's `POST /api/exec/open`.
 *
 * A personal exec uses the caller's own login token: its principal holds only
 * their devices. A workspace exec asks the server for a token bound to the
 * caller and `deviceId`, which the server mints only when the caller may
 * operate that device and, on a device they do not manage, holds an exec
 * grant. Without one the caller asks the device's managers and waits for the
 * decision (`options.wait: false` fails instead; aborting `options.signal`
 * stops the wait).
 *
 * A server older than that endpoint has no procedure for it; then the workspace
 * token of earlier CLIs is used, so exec keeps working against that server.
 * Any other refusal (a private device of another member, a viewer) is final.
 *
 * The Go gateway takes a ticket for one terminal instead (`target.engine`), also on a personal
 * device. On a workspace device it needs the same approval.
 */
export async function resolveExecToken(
  auth: Auth,
  target: { deviceId: string; engine?: 'go-v1'; workspaceId?: string },
  options: ApprovalOptions = {},
): Promise<string> {
  const { deviceId, workspaceId } = target;
  const isGo = target.engine === 'go-v1';

  const mint = async () =>
    isGo
      ? requestGoGatewayTicket(
          auth,
          { access: 'write', deviceId, kind: 'terminal', terminalId: randomUUID() },
          workspaceId,
        )
      : (await mintDeviceExecToken(auth, workspaceId, deviceId)).token;

  try {
    return await mint();
  } catch (error) {
    if (!isGo && !workspaceId && isLegacyPersonalExecUnsupported(error)) {
      return auth.token;
    }
    if (workspaceId && needsExecApproval(error) && options.wait !== false) {
      const { recheck } = await awaitExecApproval(auth, workspaceId, deviceId, options);
      try {
        return await mint();
      } catch (retryError) {
        if (recheck && needsExecApproval(retryError)) {
          throw new Error(`The request was ${recheck} before it was approved.`, {
            cause: retryError,
          });
        }
        throw retryError;
      }
    }
    if (isGo || !workspaceId || !isMissingProcedure(error)) throw error;
  }

  if (carriesWorkspaceClaim(auth.token, workspaceId)) return auth.token;
  return (await mintWorkspaceConnectToken(auth, workspaceId)).token;
}
