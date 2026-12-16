import { decodeJwt } from 'jose';

import { isMissingProcedure } from '../utils/error';
import { mintDeviceExecToken, mintWorkspaceConnectToken } from './register';

type Auth = { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' };

/** Whether `token` is a JWT whose `workspace_id` claim already names `workspaceId`. */
function carriesWorkspaceClaim(token: string, workspaceId: string): boolean {
  try {
    return decodeJwt(token).workspace_id === workspaceId;
  } catch {
    return false;
  }
}

/**
 * The bearer token for the device gateway's `POST /api/exec/open`.
 *
 * A personal exec uses the caller's own login token: its principal holds only
 * their devices. A workspace exec asks the server for a token bound to the
 * caller and `deviceId`, which the server mints only when the caller may
 * operate that device.
 *
 * A server older than that endpoint has no procedure for it; then the workspace
 * token of earlier CLIs is used, so exec keeps working against that server.
 * Any other refusal (a private device of another member, a viewer) is final.
 */
export async function resolveExecToken(
  auth: Auth,
  target: { deviceId: string; workspaceId?: string },
): Promise<string> {
  if (!target.workspaceId) return auth.token;

  try {
    return (await mintDeviceExecToken(auth, target.workspaceId, target.deviceId)).token;
  } catch (error) {
    if (!isMissingProcedure(error)) throw error;
  }

  if (carriesWorkspaceClaim(auth.token, target.workspaceId)) return auth.token;
  return (await mintWorkspaceConnectToken(auth, target.workspaceId)).token;
}
