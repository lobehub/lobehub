import { normalizeDeviceGatewayUrl } from './endpoint';

export interface GoGatewayCredential {
  serverUrl: string;
  token: string;
  tokenType: 'apiKey' | 'jwt' | 'serviceToken';
}

export type GoGatewayTicketRequest =
  | { deviceId: string; kind: 'device' }
  | { access: 'read' | 'write'; deviceId: string; kind: 'terminal'; terminalId: string };

/** The server names a reason only when the caller can do something about it. */
async function refusalReason(response: Response): Promise<string | undefined> {
  const body: unknown = await response.json().catch(() => undefined);
  const message = (body as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : undefined;
}

/**
 * The short-lived token that the Go device gateway takes. Only the server that the user logged in
 * to sees the login itself. Every connection needs a new ticket.
 */
export async function requestGoGatewayTicket(
  auth: GoGatewayCredential,
  { kind, ...body }: GoGatewayTicketRequest,
  workspaceId?: string,
): Promise<string> {
  const server = normalizeDeviceGatewayUrl(auth.serverUrl);
  if (!server || !auth.token || auth.tokenType === 'serviceToken')
    throw new Error('This device gateway needs an account login');
  const response = await fetch(`${server}/api/agent-runtime/v1/tickets/${kind}`, {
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
  if (!response.ok) {
    const reason = await refusalReason(response);
    throw new Error(
      `Device gateway ticket denied (${response.status})${reason ? `: ${reason}` : ''}`,
    );
  }
  const { token } = (await response.json()) as { token?: unknown };
  if (typeof token !== 'string' || !token) throw new Error('Invalid device gateway ticket');
  return token;
}
