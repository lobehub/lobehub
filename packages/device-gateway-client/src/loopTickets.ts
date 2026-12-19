import { normalizeDeviceGatewayUrl } from './endpoint';

export type LoopDeviceTicket = { expiresAtMs: number; gatewayUrl: string; token: string };
export type LoopDeviceCredential = {
  serverUrl: string;
  token: string;
  tokenType: 'apiKey' | 'jwt' | 'serviceToken';
};
export type IssueLoopDeviceTicket = (
  deviceId: string,
  workspaceId?: string,
) => Promise<LoopDeviceTicket>;

export const isLoopDeviceGateway = (setting?: string): boolean => {
  if (!setting || setting === 'legacy') return false;
  if (setting === 'go-v1') return true;
  throw new Error('Device gateway engine must be legacy or go-v1');
};

type TicketRequest =
  | { deviceId: string; kind: 'device' }
  | { access: 'read' | 'write'; deviceId: string; kind: 'terminal'; terminalId: string };

/** Only the signed-in application host receives an account credential.
 * The gateway sees a scoped, short-lived token, minted for this dial only.
 */
export async function requestLoopTicket(
  auth: LoopDeviceCredential,
  request: TicketRequest,
  workspaceId?: string,
): Promise<LoopDeviceTicket> {
  const server = normalizeDeviceGatewayUrl(auth.serverUrl);
  if (!server || !auth.token || auth.tokenType === 'serviceToken')
    throw new Error('Missing account credentials for device gateway');
  const { kind, ...body } = request;
  const response = await fetch(server + '/api/loop/v1/tickets/' + kind, {
    body: JSON.stringify(body),
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      [auth.tokenType === 'apiKey' ? 'X-API-Key' : 'Oidc-Auth']: auth.token,
      ...(workspaceId && { 'X-Workspace-Id': workspaceId }),
    },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Device gateway ticket denied (${response.status})`);
  const issued = (await response.json()) as Partial<LoopDeviceTicket>;
  const gatewayUrl = normalizeDeviceGatewayUrl(issued.gatewayUrl);
  if (
    !gatewayUrl ||
    !issued.token ||
    typeof issued.token !== 'string' ||
    !Number.isSafeInteger(issued.expiresAtMs) ||
    !issued.expiresAtMs ||
    issued.expiresAtMs <= Date.now()
  )
    throw new Error('Invalid device gateway ticket');
  return { gatewayUrl, token: issued.token, expiresAtMs: issued.expiresAtMs };
}
