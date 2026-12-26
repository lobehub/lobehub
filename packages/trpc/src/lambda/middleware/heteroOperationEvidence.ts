import { TRPCError } from '@trpc/server';

import type { HeteroOperationCapability } from '../../utils/internalJwt';
import { validateHeteroOperationClaims } from '../../utils/internalJwt';
import type { OIDCAuth } from '../context';

const EVIDENCE: readonly HeteroOperationCapability[] = ['acceptance:evidence'];
const FILE_STORE: readonly HeteroOperationCapability[] = ['acceptance:evidence', 'hetero:ingest'];
const AGENT_NOTIFY: readonly HeteroOperationCapability[] = ['agent:notify'];

/**
 * Routes a run's operation token may call, and the capability each needs.
 *
 * A Task run (`acceptance:evidence`) files evidence into its own verification
 * round: what `lh acceptance run result submit --operation` and
 * `lh acceptance run ingest --operation` reach on the plan-round path. The
 * round is owned by the operation's creator. On a device logged in as another
 * member the token is the only identity that can reach it, so without these
 * routes the run can produce evidence but never hand it in.
 *
 * Any run (`hetero:ingest`) also reaches the four file-store routes, to upload
 * the images its tools return (Claude Code `Read` on an image file) so the
 * ingested tool card can preview them. A device run holds no other identity
 * for the operation's owner, so without them the card shows only an
 * `[Image: …]` placeholder.
 *
 * The `verify.*` routes bind every read and write to `heteroOperationScope`,
 * and `submitCheckEvidence` takes evidence only: the verdict and the rest of
 * the result belong to the round's verifier. `verify.disputeCheck` files the
 * builder's dispute of one check in that same scoped round; the ruling comes
 * from the review panel, never from the token. `upload.createS3PreSignedUrl`
 * signs only a sized, reserved PUT under a content-addressed key.
 * `file.createFile` files what this token uploads as an acceptance or
 * tool-result attachment, kept out of the creator's library, folders and
 * knowledge bases, and private unless the agent of a public agent's run uploads
 * it on purpose, and `user.getUserState` (the report-language check) returns
 * only the response language to it.
 *
 * An external agent run (`agent:notify`) posts its own reply through
 * `agentNotify.notify`, which binds the call to `heteroOperationScope`: only
 * that run's topic and agent, only as the assistant, never starting a new turn.
 * Every other route keeps rejecting the token.
 */
export const HETERO_OPERATION_ROUTE_CAPABILITIES: ReadonlyMap<
  string,
  readonly HeteroOperationCapability[]
> = new Map([
  ['agentNotify.notify', AGENT_NOTIFY],
  ['file.checkFileHash', FILE_STORE],
  ['file.createFile', FILE_STORE],
  ['upload.abortS3Upload', FILE_STORE],
  ['upload.createS3PreSignedUrl', FILE_STORE],
  ['user.getUserState', EVIDENCE],
  ['verify.disputeCheck', EVIDENCE],
  ['verify.getRun', EVIDENCE],
  ['verify.getVerifyState', EVIDENCE],
  ['verify.listResults', EVIDENCE],
  ['verify.submitCheckEvidence', EVIDENCE],
  ['verify.uploadEvidence', EVIDENCE],
]);

/**
 * Routes of HETERO_OPERATION_ROUTE_CAPABILITIES that a `caller:act` token may
 * call as the user who started the run when it lacks the route's capability.
 * Any other route in that map refuses such a token.
 *
 * Listing a route here drops its own-round checks for those runs, so add one
 * only when acting as the user is safe, and say why.
 */
export const HETERO_CALLER_FALLBACK_ROUTES: ReadonlySet<string> = new Set([
  // An ordinary user read; only the evidence capability narrows it to the language.
  'user.getUserState',
  // Read-only probe (`lh acceptance plan state`, `lh acceptance run ingest --operation`);
  // a chat or Channel run has no Task plan round and should receive `null` instead of a
  // misleading token refusal.
  'verify.getVerifyState',
  // A chat or Channel run publishes its round as the user, so it attaches the
  // round's evidence as the user too. The route takes no verdict.
  'verify.uploadEvidence',
  // A local CLI run's `lh notify` has always posted as the user; only an external
  // agent run's token (`agent:notify`) is bound to its own operation there.
  'agentNotify.notify',
]);

const reject = (message = 'hetero-operation tokens are not accepted on this endpoint') =>
  new TRPCError({ code: 'UNAUTHORIZED', message });

/**
 * Let a `hetero-operation` token through to one of its routes, or throw.
 *
 * The token must carry a capability the route accepts, stay in the workspace
 * it was minted for, and belong to a run that is still going under a principal
 * that is still authorized — the same re-check every other operation endpoint
 * makes.
 */
export const authorizeHeteroOperationEvidence = async (params: {
  oidcAuth: OIDCAuth;
  path: string;
  workspaceId?: string | null;
}) => {
  const { oidcAuth, path, workspaceId } = params;
  const accepted = HETERO_OPERATION_ROUTE_CAPABILITIES.get(path);
  if (!accepted) throw reject();

  const claims = validateHeteroOperationClaims(oidcAuth as Record<string, unknown>);
  const capability = accepted.find((item) => claims?.capabilities.includes(item));
  if (!claims || !capability) throw reject();
  // A header naming another workspace must not move the token out of its own.
  if (workspaceId && workspaceId !== claims.workspace_id) {
    throw reject('Operation token is bound to another workspace');
  }

  // Loaded only once an operation token reaches one of its routes: `oidcAuth`
  // sits in front of every authed router, and a static import would pull the
  // workspace and RBAC models into each of them at module load.
  const [
    { getServerDB },
    { HeteroOperationPrincipalError, resolveActiveHeteroOperationPrincipal },
  ] = await Promise.all([
    import('@/database/core/db-adaptor'),
    import('@/server/services/heterogeneousAgent/operationPrincipal'),
  ]);

  try {
    const principal = await resolveActiveHeteroOperationPrincipal({
      capability,
      claims,
      db: await getServerDB(),
      operationId: claims.operation_id,
    });
    return {
      heteroOperationCapabilities: claims.capabilities,
      heteroOperationScope: principal.operationId,
      userId: principal.userId,
      workspaceId: principal.workspaceId,
    };
  } catch (error) {
    if (!(error instanceof HeteroOperationPrincipalError)) throw error;
    throw new TRPCError({
      cause: error,
      code: error.status === 401 ? 'UNAUTHORIZED' : error.status === 409 ? 'CONFLICT' : 'FORBIDDEN',
      message: error.message,
    });
  }
};
