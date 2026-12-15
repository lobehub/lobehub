import { createTRPCClient, httpLink, type Operation } from '@trpc/client';
import superjson from 'superjson';

import type { LambdaRouter } from '@/server/routers/lambda';
import type { ToolsRouter } from '@/server/routers/tools';

import { describeTokenLookup, getValidToken } from '../auth/refresh';
import { pickAuthSource } from '../auth/source';
import { CLI_API_KEY_ENV } from '../constants/auth';
import { cliClientHeaders } from '../constants/clientIdentity';
import { CLI_PRIMARY_BIN } from '../constants/identity';
import { cliPackageName } from '../pkg';
import { resolveServerUrl } from '../settings';
import { log } from '../utils/logger';
import { jsonOnlyFetch, withOperationHeader } from './httpFailure';
import { resolveWorkspaceId, withWorkspaceHeader } from './workspace';

export type TrpcClient = ReturnType<typeof createTRPCClient<LambdaRouter>>;
export type ToolsTrpcClient = ReturnType<typeof createTRPCClient<ToolsRouter>>;

const PERSONAL_KEY = '__personal__';
const _clients = new Map<string, TrpcClient>();
const _toolsClients = new Map<string, ToolsTrpcClient>();

type AuthHeaders = () => Record<string, string> | Promise<Record<string, string>>;

async function getAuthAndServer(): Promise<{
  headers: AuthHeaders;
  serverUrl: string;
}> {
  // Precedence lives in `pickAuthSource`, shared with `resolveToken` and
  // `lh doctor` so all three agree on which credential wins.
  const source = pickAuthSource();

  // LOBEHUB_JWT + LOBEHUB_SERVER env vars (used by server-side sandbox execution)
  if (source.kind === 'env-jwt') {
    const serverUrl = resolveServerUrl();

    // Read per request: `hetero exec` renews its operation token in place, and
    // its clients live for the whole run.
    const envToken = () => process.env.LOBEHUB_JWT || source.token!;
    return {
      headers: () => ({ ...cliClientHeaders, 'Oidc-Auth': envToken() }),
      serverUrl,
    };
  }

  if (source.kind === 'env-api-key') {
    const serverUrl = resolveServerUrl();

    return {
      headers: () => ({ ...cliClientHeaders, 'X-API-Key': source.token! }),
      serverUrl,
    };
  }

  const result = await getValidToken();
  if (result.status !== 'ok') {
    const report = describeTokenLookup(result);
    log.error(
      report
        ? `${report.detail} ${report.fix}`
        : `No authentication found. Run '${CLI_PRIMARY_BIN} login' (or 'npx -y ${cliPackageName} login') first, or set ${CLI_API_KEY_ENV}.`,
    );
    process.exit(1);
  }

  const serverUrl = resolveServerUrl();
  return {
    // Cached clients outlive access tokens. Resolve stored credentials for
    // every request, including journal pages after a WebSocket reconnect.
    headers: async () => {
      const current = await getValidToken();
      if (current.status !== 'ok') {
        const report = describeTokenLookup(current);
        throw new Error(report ? `${report.detail} ${report.fix}` : 'No authentication found');
      }
      return { ...cliClientHeaders, 'Oidc-Auth': current.credentials.accessToken };
    },
    serverUrl,
  };
}

export async function getTrpcClient(workspaceId?: string): Promise<TrpcClient> {
  const wsId = resolveWorkspaceId(workspaceId);
  const cacheKey = wsId ?? PERSONAL_KEY;
  const cached = _clients.get(cacheKey);
  if (cached) return cached;

  const { headers, serverUrl } = await getAuthAndServer();
  const client = createTRPCClient<LambdaRouter>({
    links: [
      httpLink({
        // An edge's HTML page fails with its status and ray id, not a JSON parse error.
        fetch: jsonOnlyFetch,
        headers: async (opts?: { op: Operation }) =>
          withOperationHeader(withWorkspaceHeader(await headers(), wsId), opts?.op.input),
        transformer: superjson,
        url: `${serverUrl}/trpc/lambda`,
      }),
    ],
  });
  _clients.set(cacheKey, client);

  return client;
}

const PINNED_PERSONAL_KEY = '__pinned_personal__';

/**
 * A client in personal scope whatever the ambient workspace
 * (`LOBEHUB_WORKSPACE_ID`, `lh workspace use`). A workspace context lists
 * personal rows next to workspace ones, but a per-device write on a personal
 * row is only accepted without the workspace header.
 */
export async function getPersonalTrpcClient(): Promise<TrpcClient> {
  const cached = _clients.get(PINNED_PERSONAL_KEY);
  if (cached) return cached;

  const { headers, serverUrl } = await getAuthAndServer();
  const client = createTRPCClient<LambdaRouter>({
    links: [
      httpLink({
        headers: async () => ({ ...(await headers()) }),
        transformer: superjson,
        url: `${serverUrl}/trpc/lambda`,
      }),
    ],
  });
  _clients.set(PINNED_PERSONAL_KEY, client);

  return client;
}

/**
 * Create an anonymous client for public Lambda procedures, without credential
 * discovery. Pass `serverUrl` to stay on the server an already-resolved
 * credential belongs to.
 */
export function createPublicLambdaClient(serverUrl: string = resolveServerUrl()): TrpcClient {
  return createTRPCClient<LambdaRouter>({
    links: [
      httpLink({
        headers: cliClientHeaders,
        transformer: superjson,
        url: `${serverUrl}/trpc/lambda`,
      }),
    ],
  });
}

/**
 * Build a Lambda tRPC client from an already-resolved auth context, without
 * re-running credential discovery. Use this when the caller already holds a
 * token (e.g. `lh connect --token <jwt>`) — `getTrpcClient` would re-resolve
 * via env/stored creds and `process.exit(1)` when none exist, which would
 * abort an otherwise-valid explicit-token session.
 */
export function createLambdaClient(
  auth: {
    serverUrl: string;
    token: string;
    tokenType: 'apiKey' | 'jwt' | 'serviceToken';
  },
  /** When set, scopes the request to a workspace (e.g. workspace-device enrollment). */
  workspaceId?: string,
): TrpcClient {
  const headers: Record<string, string> = {
    ...cliClientHeaders,
    ...(auth.tokenType === 'apiKey' ? { 'X-API-Key': auth.token } : { 'Oidc-Auth': auth.token }),
  };

  return createTRPCClient<LambdaRouter>({
    links: [
      httpLink({
        headers: workspaceId ? { ...headers, 'X-Workspace-Id': workspaceId } : headers,
        transformer: superjson,
        url: `${auth.serverUrl}/trpc/lambda`,
      }),
    ],
  });
}

/**
 * Same workspace scoping as `getTrpcClient` — the tools router is workspace
 * aware too, and dropping the header here silently ran every tools call
 * (web/local search, market) against personal scope, which also mis-attributes
 * the spend.
 */
export async function getToolsTrpcClient(workspaceId?: string): Promise<ToolsTrpcClient> {
  const wsId = resolveWorkspaceId(workspaceId);
  const cacheKey = wsId ?? PERSONAL_KEY;
  const cached = _toolsClients.get(cacheKey);
  if (cached) return cached;

  const { headers, serverUrl } = await getAuthAndServer();
  const client = createTRPCClient<ToolsRouter>({
    links: [
      httpLink({
        headers: async () => withWorkspaceHeader(await headers(), wsId),
        transformer: superjson,
        url: `${serverUrl}/trpc/tools`,
      }),
    ],
  });
  _toolsClients.set(cacheKey, client);

  return client;
}
