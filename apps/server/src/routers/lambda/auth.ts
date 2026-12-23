import { TRPCError } from '@trpc/server';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { OIDCService } from '@/server/services/oidc';

/**
 * Where the effective workspace of a request came from:
 * - `apiKey`: a workspace API key, which binds every call to its own workspace
 *   regardless of `X-Workspace-Id`;
 * - `header`: a session/OIDC request scoped by `X-Workspace-Id`;
 * - `personal`: no workspace is in effect.
 */
export type CredentialScopeSource = 'apiKey' | 'header' | 'personal';

export interface CredentialScope {
  scope: 'personal' | 'workspace';
  source: CredentialScopeSource;
  workspaceId: string | null;
}

export interface CliPairingCode {
  code: string;
  /** Seconds until the code expires. */
  expiresIn: number;
}

export const authRouter = router({
  /**
   * Mint a one-time code that `lh login --pair <code>` redeems for CLI tokens without a browser,
   * so a single pasted prompt can sign an agent's machine in.
   *
   * The code carries the caller's full CLI access, so only a signed-in browser session may mint
   * one: an API key (scoped or not) or an OIDC token handed to another client would otherwise
   * trade itself up for a full-access CLI login.
   */
  createCliPairingCode: authedProcedure.mutation(async ({ ctx }): Promise<CliPairingCode> => {
    if (ctx.apiKeyScopes !== undefined || ctx.oidcAuth) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'CLI pairing codes can only be created from a signed-in browser session',
      });
    }

    const oidcService = await OIDCService.initialize();
    return oidcService.createCliPairingCode(ctx.userId);
  }),

  /**
   * The workspace scope the presented credential actually runs under, so a
   * client (e.g. `lh whoami`) reports it instead of guessing it locally.
   *
   * Runs behind `wsCompatProcedure`, the same middleware chain as the content
   * routers: the cloud `cloudWorkspaceAuth` demotes a header naming a workspace
   * the caller is not a member of to personal mode, and this reports the scope
   * left after that — not the raw header.
   */
  getScope: wsCompatProcedure.query(({ ctx }): CredentialScope => {
    const workspaceId = ctx.workspaceId ?? null;

    if (!workspaceId) return { scope: 'personal', source: 'personal', workspaceId: null };

    // `apiKeyScopes` is set (a list, or `null` for full access) only when the
    // request authenticated with an API key; `createLambdaContext` then pins
    // `workspaceId` to the key's own workspace.
    const source = ctx.apiKeyScopes !== undefined ? 'apiKey' : 'header';

    return { scope: 'workspace', source, workspaceId };
  }),
});
