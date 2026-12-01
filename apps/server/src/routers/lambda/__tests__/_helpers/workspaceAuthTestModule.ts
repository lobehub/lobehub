import { vi } from 'vitest';

/**
 * The `@/business/server/trpc-middlewares/workspaceAuth` module as a unit test
 * wants it: the same exports, with the membership-verifying builder replaced by
 * a pass-through one.
 *
 * `X-Workspace-Id` is a claim, and in production `wsCompatProcedure` proves it
 * against `workspace_members`. A suite that builds its caller context by hand
 * (and usually mocks the database) is asserting something else, so it keeps the
 * pre-verification builder: no membership row has to exist for a hand-made ctx.
 * Real verification is covered by `workspaceAuth.test.ts` and
 * `workspaceScope.content.test.ts`.
 *
 * Inline `vi.mock` factories are the usual spelling; this helper exists for the
 * suites that are at the 1200-line limit (`sandboxStorage.test.ts`) and cannot
 * afford the inline block.
 */
export const workspaceAuthTestModule = async () => {
  const [actual, { authedProcedure }, { trpc }] = await Promise.all([
    vi.importActual<Record<string, unknown>>('@/business/server/trpc-middlewares/workspaceAuth'),
    import('@/libs/trpc/lambda'),
    import('@/libs/trpc/lambda/init'),
  ]);
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRoleWhenScoped: () => passThrough,
    wsCompatProcedure: authedProcedure,
  };
};
