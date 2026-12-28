import { pickAuthSource } from '../auth/source';
import { isMissingProcedure } from '../utils/error';
import type { TrpcClient } from './client';
import { resolveWorkspaceScope, type WorkspaceScopeSource } from './workspace';

export interface RequestScope {
  source: 'apiKey' | 'header' | WorkspaceScopeSource;
  workspaceId?: string;
}

/** The scope the server actually ran the request under. */
export async function fetchRequestScope(client: TrpcClient): Promise<RequestScope> {
  try {
    const { source, workspaceId } = await client.auth.getScope.query();
    return { source, workspaceId: workspaceId ?? undefined };
  } catch (error) {
    if (!isMissingProcedure(error)) throw error;
    // Self-hosted servers older than this CLI have no `auth.getScope`;
    // report the scope this CLI sends instead.
    return resolveWorkspaceScope();
  }
}

/**
 * A workspace API key pins its own workspace on the server, and nothing local
 * reveals which, so under an API key only the server knows the scope. Other
 * credentials run under the scope this CLI sends, which needs no round trip.
 */
export const isScopeSetByApiKey = () => pickAuthSource().kind === 'env-api-key';
