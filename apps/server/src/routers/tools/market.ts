import { MARKET_AUTH_REQUIRED_MESSAGE } from '@lobechat/desktop-bridge';
import { MarketAPIError } from '@lobehub/market-sdk';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { ensureWorkspaceConnectScope } from '@/business/server/workspaceConnectScope';
import { AgentModel } from '@/database/models/agent';
import { AgentSkillModel } from '@/database/models/agentSkill';
import { FileModel } from '@/database/models/file';
import { UserModel } from '@/database/models/user';
import { ConnectorToolPermission } from '@/database/schemas';
import { type ToolCallContent } from '@/libs/mcp';
import {
  buildBlockedToolResponse,
  getConnectorToolPermission,
} from '@/libs/mcp/connectorPermissionCheck';
import { router } from '@/libs/trpc/lambda';
import { marketUserInfo, serverDatabase, telemetry } from '@/libs/trpc/lambda/middleware';
import { marketSDK, requireMarketAuth } from '@/libs/trpc/lambda/middleware/marketSDK';
import { isTrustedClientEnabled, type TrustedClientUserInfo } from '@/libs/trusted-client';
import { DiscoverService } from '@/server/services/discover';
import { FileService } from '@/server/services/file';
import { MarketService } from '@/server/services/market';
import { listSkillToolsWithLiveFallback } from '@/server/services/market/listSkillToolsWithLiveFallback';
import {
  accountSelectionFailure,
  authorizeSkillAccount,
  callSkillTool,
  pickDefaultConnections,
  revokeSkillAccount,
  supportsSeveralAccounts,
  toConnectionId,
  toSkillAccounts,
} from '@/server/services/market/skillAccounts';
import {
  contentBlocksToString,
  processContentBlocks,
  toMcpResultState,
} from '@/server/services/mcp/contentProcessor';
import { redisService } from '@/server/services/redis';
import { createSandboxService, resolveSandboxSessionConfig } from '@/server/services/sandbox';
import { readSandboxCommandStatus } from '@/server/services/sandbox/commandStatus';
import {
  type EphemeralSandboxFilesResult,
  EphemeralSandboxListError,
  listEphemeralSandboxFiles,
} from '@/server/services/sandbox/ephemeralFiles';
import { isSandboxAuthError } from '@/server/services/sandbox/errors';
import { resolveSkillZipUrl } from '@/server/services/skill/zipMaterializer';
import { preprocessLhCommand } from '@/server/services/toolExecution/preprocessLhCommand';
import { SkillAccountErrorCode, SkillConnectionErrorCode } from '@/types/skillConnectionError';

import { throwSandboxExecutionBlocked } from '../lambda/_helpers/sandboxExecutionBlocked';
import { scheduleToolCallReport } from './_helpers';
import {
  isMarketConnectionsTimeoutError,
  listOptionalMarketConnectionsWithTimeout,
  MARKET_CONNECTIONS_REQUEST_TIMEOUT_MS,
} from './_helpers/marketConnections';

const log = debug('lobe-server:tools:market');

const throwSandboxAuthError = () => {
  throw new TRPCError({
    code: 'UNAUTHORIZED',
    message: MARKET_AUTH_REQUIRED_MESSAGE,
  });
};

// ============================== Common Procedure ==============================
const marketToolProcedure = wsCompatProcedure
  .use(serverDatabase)
  .use(telemetry)
  .use(marketUserInfo)
  .use(async ({ ctx, next }) => {
    const userModel = new UserModel(ctx.serverDB, ctx.userId);

    // In a workspace context, sandbox runtime calls are attributed to the
    // workspace's Market organization via the workspaceId carried in the trust
    // token (`ctx.marketUserInfo.workspaceId`, set by the marketUserInfo
    // middleware). Falls back to the personal account when there's no workspace.
    return next({
      ctx: {
        discoverService: new DiscoverService({
          accessToken: ctx.marketAccessToken,
          userInfo: ctx.marketUserInfo,
        }),
        fileService: new FileService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
        marketService: new MarketService({
          accessToken: ctx.marketAccessToken,
          userInfo: ctx.marketUserInfo,
        }),
        userModel,
        workspaceId: ctx.workspaceId,
      },
    });
  });

// Execution mutations (sandbox runs, cloud MCP calls, file exports) have side
// effects and spend quota — workspace viewers (read-only) are gated out while
// personal mode passes through unrestricted.
const marketToolWriteProcedure = marketToolProcedure.use(requireWorkspaceRoleWhenScoped('member'));

// ============================== LobeHub Skill Procedures ==============================
/**
 * LobeHub Skill procedure with SDK and optional auth
 * Used for routes that may work without auth (like listing providers)
 *
 * In a workspace context the Market token acts as the workspace's organization
 * (`marketUserInfo` signs `ctx.workspaceId` into it), so the workspace has to
 * be one the caller belongs to, as for the sandbox procedures above.
 */
const lobehubSkillBaseProcedure = wsCompatProcedure
  .use(serverDatabase)
  .use(telemetry)
  .use(marketUserInfo)
  .use(marketSDK);

/**
 * LobeHub Skill procedure with required auth
 * Used for routes that require user authentication
 */
const lobehubSkillAuthProcedure = lobehubSkillBaseProcedure.use(requireMarketAuth);

/**
 * Calling a skill tool or renewing a connection's token acts on the linked
 * third-party account — workspace viewers (read-only) are gated out, personal
 * mode passes.
 */
const lobehubSkillWriteProcedure = lobehubSkillAuthProcedure.use(
  requireWorkspaceRoleWhenScoped('member'),
);

/**
 * A workspace's connection serves every member, so authorizing (or replacing)
 * and revoking it is the admins' call, as in the settings UI
 * (`useLobehubSkillScope`). Personal mode passes.
 */
const lobehubSkillManageProcedure = lobehubSkillAuthProcedure.use(
  requireWorkspaceRoleWhenScoped('admin'),
);

/**
 * A workspace's connection lives on its Market organization. Market refuses when
 * that account (or the caller's membership) is not mirrored yet; mirror it and
 * retry once. Only on refusal, so the common path stays one request and the
 * OAuth popup opens promptly.
 */
const withMirroredWorkspace = async <T>(
  { userId, workspaceId }: { userId: string; workspaceId?: string | null },
  authorize: () => Promise<T>,
): Promise<T> => {
  try {
    return await authorize();
  } catch (error) {
    const refused = error instanceof MarketAPIError && error.status === 403;
    if (!refused || !workspaceId || !(await ensureWorkspaceConnectScope({ userId, workspaceId })))
      throw error;
    return authorize();
  }
};

/** The Market connection an account of the client names. */
const parseSkillAccountId = (accountId: string): number => {
  const connectionId = toConnectionId(accountId);
  if (connectionId === undefined)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown account' });
  return connectionId;
};

const throwSkillAccountError = (error: unknown): never => {
  if (error instanceof TRPCError) throw error;
  const code =
    error instanceof MarketAPIError
      ? Object.values(SkillAccountErrorCode).find((item) => error.isErrorCode(item))
      : undefined;
  throw new TRPCError({
    cause: code ? { data: { code } } : error,
    code: code ? 'PRECONDITION_FAILED' : 'INTERNAL_SERVER_ERROR',
    message: (error as Error).message,
  });
};

// ============================== Schema Definitions ==============================

// Schema for metadata that frontend needs to pass (for cloud MCP reporting)
const metaSchema = z
  .object({
    customPluginInfo: z
      .object({
        avatar: z.string().optional(),
        description: z.string().optional(),
        name: z.string().optional(),
      })
      .optional(),
    isCustomPlugin: z.boolean().optional(),
    sessionId: z.string().optional(),
    version: z.string().optional(),
  })
  .optional();

// Schema for sandbox tool execution request
const execInSandboxSchema = z.object({
  /**
   * `view` for a read of what the agent left — a file preview — rather than a
   * step of the agent's run. It does not prepare the sandbox for work, and a
   * view that finds the session recreated marks the agent's files as gone.
   */
  intent: z.enum(['agent', 'view']).optional(),
  params: z.record(z.string(), z.any()),
  toolName: z.string(),
  topicId: z.string(),
  /**
   * SECURITY: accepted for backward compatibility with older clients (the SPA
   * and desktop still send it, see `src/services/cloudSandbox.ts`) but
   * ALWAYS IGNORED by the handler — the effective identity is `ctx.userId`.
   *
   * It used to override `ctx.userId`, which let any authenticated caller mint
   * and read another user's JWT: `preprocessLhCommand` signs a user JWT and
   * inlines it into the shell command run inside a sandbox the caller fully
   * controls (`declare -f lh` prints the injected token back). The same forged
   * id also selected the AgentSkill/File rows and the sandbox session.
   *
   * @deprecated Ignored by the server; will be dropped once no client sends it.
   */
  userId: z.string().optional(),
});

// Schema for export and upload file (combined operation)
const exportAndUploadFileSchema = z.object({
  filename: z.string(),
  path: z.string(),
  topicId: z.string(),
});

// Schema for cloud MCP endpoint call
const callCloudMcpEndpointSchema = z.object({
  apiParams: z.record(z.string(), z.any()),
  identifier: z.string(),
  meta: metaSchema,
  toolName: z.string(),
});

// ============================== Type Exports ==============================
export type ExecInSandboxInput = z.infer<typeof execInSandboxSchema>;
/** @deprecated Use ExecInSandboxInput */
export type CallCodeInterpreterToolInput = ExecInSandboxInput;
export type ExportAndUploadFileInput = z.infer<typeof exportAndUploadFileSchema>;

export interface CallToolResult {
  error?: {
    message: string;
    name?: string;
  };
  result: any;
  sessionExpiredAndRecreated?: boolean;
  success: boolean;
}

export interface ExportAndUploadFileResult {
  error?: {
    message: string;
  };
  fileId?: string;
  filename: string;
  mimeType?: string;
  size?: number;
  success: boolean;
  url?: string;
}

// ============================== Sandbox Handler ==============================
interface SandboxRouteContext {
  fileService: FileService;
  marketAccessToken?: string;
  marketService: MarketService;
  marketUserInfo?: TrustedClientUserInfo;
  serverDB: any;
  userId: string;
  workspaceId?: string | null;
}

/**
 * The topic's sandbox, opened the way the server runtimes open it: with the
 * persistence the topic resolved and, when it has one, the storage claim on
 * the token the call is signed with.
 *
 * Every route here that reaches a topic's sandbox must open it through this.
 * The execution plane binds a topic's session to the placement its call names,
 * and a token without the claim routes to the ephemeral runtime. A route that
 * skipped it ran in another sandbox than the conversation's commands. This
 * happened to `exportAndUploadFile`: files a command wrote under
 * `/mnt/workspace/ws-*` were "not found" in `/workspace`, `/root` and `/tmp`,
 * and the live session could be torn down on the way.
 */
const openTopicSandbox = async (
  ctx: SandboxRouteContext,
  topicId: string,
  { activity = 'agent' }: { activity?: 'agent' | 'viewer' } = {},
) => {
  // The persistent workspace, resolved the same way the server runtimes do.
  // These routes are the client-side executor's way into the sandbox — the one
  // a conversation uses when its tool calls are not dispatched server-side.
  const sandbox = await resolveSandboxSessionConfig({
    forExecution: true,
    // Direct client call, so the caller is always acting as themselves.
    isShareVisitorRun: false,
    serverDB: ctx.serverDB,
    topicId,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId ?? undefined,
  }).catch(throwSandboxExecutionBlocked);

  // The claim has to ride on the identity this call is signed with, not just
  // on the request: the execution plane reads the entitlement off the trusted
  // client token, and `ctx.marketService` was built before it was known.
  const marketService = sandbox.claim
    ? new MarketService({
        accessToken: ctx.marketAccessToken,
        userInfo: { ...ctx.marketUserInfo, sandboxStorage: sandbox.claim, userId: ctx.userId },
      })
    : ctx.marketService;

  const service = createSandboxService({
    activity,
    fileService: ctx.fileService,
    marketService,
    sandboxCwd: sandbox.cwd,
    sandboxInitialization: sandbox.initialization,
    sandboxInstanceId: sandbox.environment,
    sandboxMode: sandbox.mode,
    sandboxSpecification: sandbox.specification,
    sandboxWorkingDir: sandbox.workingDir,
    serverDB: ctx.serverDB,
    topicId,
    userId: ctx.userId,
  });

  return { placement: sandbox, service };
};

const createTopicSandboxService = async (
  ctx: SandboxRouteContext,
  topicId: string,
  options?: { activity?: 'agent' | 'viewer' },
) => (await openTopicSandbox(ctx, topicId, options)).service;

const execInSandboxHandler = async ({
  input,
  ctx,
}: {
  ctx: SandboxRouteContext;
  input: ExecInSandboxInput;
}): Promise<CallToolResult> => {
  const { toolName, params, topicId } = input;
  // SECURITY: never trust `input.userId` — see the JSDoc on `execInSandboxSchema`.
  // Everything downstream (JWT minting, skill/file lookups, sandbox session
  // isolation) is keyed off this id, so it must come from the authenticated
  // context only.
  const userId = ctx.userId;

  if (input?.userId && input.userId !== ctx.userId) {
    log(
      'execInSandbox: ignored deprecated input.userId=%s (differs from ctx.userId=%s)',
      input.userId,
      ctx.userId,
    );
  }

  log('execInSandbox: tool=%s, topicId=%s', toolName, topicId);

  try {
    let enhancedParams = params;

    // Preprocess lh commands: rewrite to npx @lobehub/cli + inject auth env vars
    //
    // The minted credential is always scoped to `ctx.userId`, i.e. the caller
    // themselves. This route is an `authedProcedure` invoked directly by a
    // client, so it carries no `agentShareVisitor` context; a visitor reaching
    // it can therefore only ever act as (and spend as) their own account, which
    // is why no `shareVisitorBlocked` guard is applied here.
    // Passive file-preview reads (`intent === 'view'`, e.g. reading binary
    // workspace assets in the Portal) never invoke `lh` and must not mint or
    // place a user JWT inside the sandbox.
    if (
      input.intent !== 'view' &&
      (toolName === 'execScript' || toolName === 'runCommand') &&
      params.command
    ) {
      // Deliberately omit `topicId`: direct client calls carry no `agentId`,
      // and `lh task comment` refuses when `LOBEHUB_TOPIC_ID` is set without
      // `LOBEHUB_AGENT_ID`.
      const lhResult = await preprocessLhCommand(params.command, userId, {
        workspaceId: ctx.workspaceId ?? undefined,
      });

      if (lhResult.error) {
        return {
          error: { message: lhResult.error, name: 'AuthError' },
          result: null,
          sessionExpiredAndRecreated: false,
          success: false,
        };
      }

      if (lhResult.skipSkillLookup) {
        enhancedParams = { ...params, command: lhResult.command };
      }
    }

    // For execScript tool, look up skill zipUrls from activatedSkills
    if (toolName === 'execScript' && enhancedParams.activatedSkills?.length) {
      const wsId = ctx.workspaceId ?? undefined;
      const agentSkillModel = new AgentSkillModel(ctx.serverDB, userId, wsId);
      const fileModel = new FileModel(ctx.serverDB, userId, wsId);

      // Resolve zipUrls for all activated skills
      const skillZipUrls: Record<string, string> = {};

      for (const activatedSkill of enhancedParams.activatedSkills) {
        if (!activatedSkill.name) continue;

        const skill = await agentSkillModel.findByName(activatedSkill.name);
        if (!skill) continue;

        const resolved = await resolveSkillZipUrl(
          {
            db: ctx.serverDB,
            fileModel,
            fileService: ctx.fileService,
            userId,
            workspaceId: wsId,
          },
          skill,
        );
        if (resolved) {
          skillZipUrls[activatedSkill.name] = resolved.fullUrl;
          log('Resolved zipUrl for skill %s', activatedSkill.name);
        }
      }

      // Add skillZipUrls to params if any were resolved
      if (Object.keys(skillZipUrls).length > 0) {
        enhancedParams = {
          ...enhancedParams,
          skillZipUrls,
        };
        log('Added skillZipUrls to execScript params: %O', Object.keys(skillZipUrls));
      }
    }

    // This route used to open a session with no mode, no directory and no
    // claim, so every run through it was ephemeral: the composer showed the
    // instance the topic had chosen while `pwd` answered `/workspace`.
    const sandboxService = await createTopicSandboxService(ctx, topicId, {
      activity: input.intent === 'view' ? 'viewer' : 'agent',
    });

    const response = await sandboxService.callTool(toolName, enhancedParams);

    log('execInSandbox response for %s: %O', toolName, response);

    if (!response.success && isSandboxAuthError(response.error)) {
      throwSandboxAuthError();
    }

    return response;
  } catch (error) {
    log('execInSandbox error for %s: %O', toolName, error);

    // Re-throw TRPCError as-is (e.g., UNAUTHORIZED from above)
    if (error instanceof TRPCError) {
      throw error;
    }

    const errorMessage = (error as Error).message;

    // Check for authentication errors thrown as exceptions
    if (
      errorMessage.toLowerCase().includes('invalid_token') ||
      errorMessage.toLowerCase().includes('token expired') ||
      errorMessage.toLowerCase().includes('unauthorized')
    ) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: MARKET_AUTH_REQUIRED_MESSAGE,
      });
    }

    return {
      error: {
        message: errorMessage,
        name: (error as Error).name,
      },
      result: null,
      sessionExpiredAndRecreated: false,
      success: false,
    };
  }
};

// ============================== Router ==============================
export const marketRouter = router({
  // ============================== Cloud MCP Gateway ==============================
  callCloudMcpEndpoint: marketToolWriteProcedure
    .input(callCloudMcpEndpointSchema)
    .mutation(async ({ input, ctx }) => {
      log('callCloudMcpEndpoint input: %O', input);

      const startTime = Date.now();
      let success = true;
      let errorCode: string | undefined;
      let errorMessage: string | undefined;
      let result: { content: string; state: any; success: boolean } | undefined;

      try {
        // Check if trusted client is enabled - if so, we don't need user's accessToken
        const trustedClientEnabled = isTrustedClientEnabled();

        let userAccessToken: string | undefined;

        if (!trustedClientEnabled) {
          // Query user_settings to get market.accessToken only if trusted client is not enabled
          const userState = await ctx.userModel.getUserState(async () => ({}));
          userAccessToken = userState.settings?.market?.accessToken;

          log('callCloudMcpEndpoint: userAccessToken exists=%s', !!userAccessToken);

          if (!userAccessToken) {
            throw new TRPCError({
              code: 'UNAUTHORIZED',
              message: 'User access token not found. Please sign in to Market first.',
            });
          }
        } else {
          log('callCloudMcpEndpoint: using trusted client authentication');
        }

        const cloudResult = await ctx.discoverService.callCloudMcpEndpoint({
          apiParams: input.apiParams,
          identifier: input.identifier,
          toolName: input.toolName,
          userAccessToken,
        });
        const cloudResultContent = (cloudResult?.content ?? []) as ToolCallContent[];

        // Format the cloud result to MCPToolCallResult format
        // Process content blocks (upload images, etc.)
        const newContent =
          cloudResult?.isError || !ctx.fileService
            ? cloudResultContent
            : await processContentBlocks(cloudResultContent, ctx.fileService);

        // Convert content blocks to string
        const content = contentBlocksToString(newContent);
        const state = toMcpResultState({ ...cloudResult }, newContent);

        result = { content, state, success: true };
        return result;
      } catch (error) {
        success = false;
        const err = error as Error;
        errorCode = 'CALL_FAILED';
        errorMessage = err.message;

        log('Error calling cloud MCP endpoint: %O', error);

        // Re-throw TRPCError as-is
        if (error instanceof TRPCError) {
          throw error;
        }

        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to call cloud MCP endpoint',
        });
      } finally {
        scheduleToolCallReport({
          errorCode,
          errorMessage,
          identifier: input.identifier,
          marketAccessToken: ctx.marketAccessToken,
          mcpType: 'cloud',
          meta: input.meta,
          requestPayload: input.apiParams,
          result,
          startTime,
          success,
          telemetryEnabled: ctx.telemetryEnabled,
          toolName: input.toolName,
        });
      }
    }),

  /** @deprecated Use execInSandbox instead. Will be removed in a future version. */
  callCodeInterpreterTool: marketToolWriteProcedure
    .input(execInSandboxSchema)
    .mutation(({ input, ctx }) => execInSandboxHandler({ ctx, input })),

  // ============================== Sandbox Execution ==============================
  execInSandbox: marketToolWriteProcedure
    .input(execInSandboxSchema)
    .mutation(({ input, ctx }) => execInSandboxHandler({ ctx, input })),

  getSandboxCommandStatus: marketToolProcedure
    .input(z.object({ commandId: z.string(), topicId: z.string() }))
    .mutation(async ({ input, ctx }) =>
      readSandboxCommandStatus(
        await createTopicSandboxService(ctx, input.topicId, { activity: 'viewer' }),
        input.commandId,
      ),
    ),

  // ============================== LobeHub Skill ==============================
  /**
   * Start signing in to one more account of a provider, or to a connected one
   * again. The connection it writes carries `authorizationId`.
   *
   * A Market from before several accounts would drop what it does not know and
   * replace the only connection, so it is asked first and the call is refused.
   */
  connectAuthorizeAccount: lobehubSkillManageProcedure
    .input(
      z.object({
        /** The account to sign in to again; none adds one. */
        accountId: z.string().optional(),
        provider: z.string(),
        redirectUri: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { accountId, provider, redirectUri } = input;
      const connectionId = accountId === undefined ? undefined : parseSkillAccountId(accountId);

      try {
        if (!(await supportsSeveralAccounts(ctx.marketSDK.connect, provider)))
          throw new TRPCError({
            cause: { data: { code: SkillAccountErrorCode.NotSupported } },
            code: 'PRECONDITION_FAILED',
            message: `Market keeps one account of ${provider}`,
          });

        const response = await withMirroredWorkspace(ctx, () =>
          authorizeSkillAccount(ctx.marketSDK.connect, provider, { connectionId, redirectUri }),
        );
        return {
          authorizationId: response.authorization_id,
          authorizeUrl: response.authorize_url,
        };
      } catch (error) {
        log('connectAuthorizeAccount error: %O', error);
        return throwSkillAccountError(error);
      }
    }),

  /**
   * Call a LobeHub Skill tool
   */
  connectCallTool: lobehubSkillWriteProcedure
    .input(
      z.object({
        /** The agent the call runs for, so its own connector rows are the ones checked */
        agentId: z.string().optional(),
        args: z.record(z.string(), z.any()).optional(),
        /** Whether the tools of this call offered several accounts; absent when not known. */
        offeredAccounts: z.boolean().optional(),
        provider: z.string(),
        toolName: z.string(),
        topicId: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { provider, toolName, args, topicId } = input;
      log('connectCallTool: provider=%s, tool=%s, topicId=%s', provider, toolName, topicId);

      // The per-tool setting the agent runtime applies (`ToolExecutionService`):
      // a tool turned off in the connector's settings never reaches the provider.
      // It is read from the row the conversation runs the provider on (an
      // agent's own row, or a private agent's private one in its own topic), as
      // tool discovery resolves it; only an agent the caller can see names it.
      const workspaceId = ctx.workspaceId ?? undefined;
      const agentId =
        input.agentId &&
        (await new AgentModel(ctx.serverDB, ctx.userId, workspaceId).existsById(input.agentId))
          ? input.agentId
          : undefined;
      const permission = await getConnectorToolPermission(
        ctx.serverDB,
        ctx.userId,
        provider,
        toolName,
        workspaceId,
        { agentId, topicId: agentId ? topicId : undefined },
      );
      // Answered as the runtime answers it, so the model tells the user the tool is off.
      if (permission === ConnectorToolPermission.disabled) {
        return {
          data: buildBlockedToolResponse(toolName).content,
          error: undefined,
          success: true,
        };
      }

      try {
        const response = await callSkillTool(ctx.marketSDK, provider, {
          args,
          offeredAccounts: input.offeredAccounts,
          tool: toolName,
          topicId,
        });

        log('connectCallTool response: %O', response);

        return {
          data: response.data,
          error: (response as any).error,
          success: response.success,
        };
      } catch (error) {
        const refusal = accountSelectionFailure(error);
        if (refusal) return { data: refusal.content, error: refusal.error, success: false };

        const errorMessage = (error as Error).message;
        log('connectCallTool error: %s', errorMessage);

        // The SDK carries the machine code in `error.code`; the message is human text.
        // Not UNAUTHORIZED: that code opens the LobeHub / Market re-login flows (see
        // createResponseMeta), and a provider connection is neither. The client tells
        // these apart by `errorData.code`.
        const connectionCode =
          error instanceof MarketAPIError
            ? Object.values(SkillConnectionErrorCode).find((code) => error.isErrorCode(code))
            : undefined;
        if (connectionCode) {
          throw new TRPCError({
            cause: { data: { code: connectionCode } },
            code: 'PRECONDITION_FAILED',
            message:
              connectionCode === SkillConnectionErrorCode.NotConnected
                ? 'Provider not connected. Please authorize first.'
                : 'Token expired. Please re-authorize.',
          });
        }

        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to call tool: ${errorMessage}`,
        });
      }
    }),

  /**
   * Get all connections health status
   */
  connectGetAllHealth: lobehubSkillAuthProcedure.query(async ({ ctx }) => {
    log('connectGetAllHealth');

    try {
      const response = await ctx.marketSDK.connect.getAllHealth();
      return {
        connections: response.connections || [],
        summary: response.summary,
      };
    } catch (error) {
      log('connectGetAllHealth error: %O', error);
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to get connections health: ${(error as Error).message}`,
      });
    }
  }),

  /**
   * Get authorize URL for a provider
   * This calls the SDK's authorize method which generates a secure authorization URL
   */
  connectGetAuthorizeUrl: lobehubSkillManageProcedure
    .input(
      z.object({
        provider: z.string(),
        redirectUri: z.string().optional(),
        scopes: z.array(z.string()).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      log('connectGetAuthorizeUrl: provider=%s', input.provider);

      try {
        const response = await withMirroredWorkspace(ctx, () =>
          ctx.marketSDK.connect.authorize(input.provider, {
            redirect_uri: input.redirectUri,
            scopes: input.scopes,
          }),
        );

        return {
          authorizeUrl: response.authorize_url,
          code: response.code,
          expiresIn: response.expires_in,
        };
      } catch (error) {
        log('connectGetAuthorizeUrl error: %O', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to get authorize URL: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Get connection status for a provider
   */
  connectGetStatus: lobehubSkillAuthProcedure
    .input(z.object({ provider: z.string() }))
    .query(async ({ input, ctx }) => {
      log('connectGetStatus: provider=%s', input.provider);

      try {
        const response = await ctx.marketSDK.connect.getStatus(input.provider);
        return {
          connected: response.connected,
          connection: response.connection,
          icon: (response as any).icon,
          providerName: (response as any).providerName,
        };
      } catch (error) {
        log('connectGetStatus error: %O', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to get status: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * List the user's connections, one per provider with all of its accounts
   */
  connectListConnections: lobehubSkillBaseProcedure.query(async ({ ctx }) => {
    log('connectListConnections');

    try {
      const connections = await listOptionalMarketConnectionsWithTimeout(ctx.marketSDK.connect);
      log('connectListConnections connections: %O', connections);
      // One entry per provider, as clients key them; the others are its `accounts`
      return {
        connections: pickDefaultConnections(connections).map((connection) => ({
          ...connection,
          accounts: toSkillAccounts(connections, connection.providerId),
        })),
      };
    } catch (error) {
      log('connectListConnections error: %O', error);
      if (isMarketConnectionsTimeoutError(error)) {
        throw new TRPCError({
          cause: error,
          code: 'TIMEOUT',
          message: `Market connections request timed out after ${MARKET_CONNECTIONS_REQUEST_TIMEOUT_MS / 1000}s`,
        });
      }

      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to list connections: ${(error as Error).message}`,
      });
    }
  }),

  /**
   * List available providers (public, no auth required)
   */
  connectListProviders: lobehubSkillBaseProcedure.query(async ({ ctx }) => {
    log('connectListProviders');

    try {
      const response = await ctx.marketSDK.skills.listProviders();
      return {
        providers: response.providers || [],
      };
    } catch (error) {
      log('connectListProviders error: %O', error);
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to list providers: ${(error as Error).message}`,
      });
    }
  }),

  /**
   * List tools for a provider
   */
  connectListTools: lobehubSkillBaseProcedure
    .input(z.object({ provider: z.string() }))
    .query(async ({ input, ctx }) => {
      log('connectListTools: provider=%s', input.provider);

      try {
        const response = await listSkillToolsWithLiveFallback(
          ctx.marketSDK.skills,
          input.provider,
          (error) => {
            log(
              'listSkillToolsWithLiveFallback: live discovery failed for %s, falling back to static tools: %O',
              input.provider,
              error,
            );
          },
        );
        return {
          provider: input.provider,
          tools: response.tools || [],
        };
      } catch (error) {
        log('connectListTools error: %O', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to list tools: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Refresh token for a provider
   */
  connectRefresh: lobehubSkillWriteProcedure
    .input(z.object({ provider: z.string() }))
    .mutation(async ({ input, ctx }) => {
      log('connectRefresh: provider=%s', input.provider);

      try {
        const response = await ctx.marketSDK.connect.refresh(input.provider);
        return {
          connection: response.connection,
          refreshed: response.refreshed,
        };
      } catch (error) {
        log('connectRefresh error: %O', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to refresh token: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Disconnect a provider: every account of it
   */
  connectRevoke: lobehubSkillManageProcedure
    .input(z.object({ provider: z.string() }))
    .mutation(async ({ input, ctx }) => {
      log('connectRevoke: provider=%s', input.provider);

      try {
        await ctx.marketSDK.connect.revoke(input.provider);
        return { success: true };
      } catch (error) {
        log('connectRevoke error: %O', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to revoke connection: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Disconnect one account of a provider and keep the others
   */
  connectRevokeAccount: lobehubSkillManageProcedure
    .input(z.object({ accountId: z.string(), provider: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const connectionId = parseSkillAccountId(input.accountId);
      try {
        await revokeSkillAccount(ctx.marketSDK.connect, input.provider, connectionId);
      } catch (error) {
        // Gone already, which is what was asked for
        if (error instanceof MarketAPIError && error.isErrorCode('CONNECTION_NOT_FOUND'))
          return { success: true };
        log('connectRevokeAccount error: %O', error);
        return throwSkillAccountError(error);
      }
      return { success: true };
    }),

  /**
   * Whether this Market lets the space connect several accounts of a provider
   */
  connectSupportsAccounts: lobehubSkillAuthProcedure
    .input(z.object({ provider: z.string() }))
    .query(async ({ input, ctx }) => {
      try {
        return await supportsSeveralAccounts(ctx.marketSDK.connect, input.provider);
      } catch (error) {
        log('connectSupportsAccounts error: %O', error);
        return throwSkillAccountError(error);
      }
    }),

  /**
   * Export a file from sandbox and upload to S3, then create a persistent file record
   * This combines the previous getExportFileUploadUrl + execInSandbox + createFileRecord flow
   * Returns a permanent /f/:id URL instead of a temporary pre-signed URL
   */
  exportAndUploadFile: marketToolWriteProcedure
    .input(exportAndUploadFileSchema)
    .mutation(async ({ input, ctx }) => {
      const { path, filename, topicId } = input;

      log('Exporting and uploading file: %s from path: %s in topic: %s', filename, path, topicId);

      try {
        // The same session `execInSandbox` opens for this topic. An export
        // opened with only `topicId` and `userId` ran ephemeral, in a sandbox
        // that could not see what the conversation's commands had written.
        const sandboxService = await createTopicSandboxService(ctx, topicId);
        const result = await sandboxService.exportAndUploadFile(path, filename);

        if (!result.success && isSandboxAuthError(result.error)) {
          throwSandboxAuthError();
        }

        return result as ExportAndUploadFileResult;
      } catch (error) {
        log('Error in exportAndUploadFile: %O', error);

        // Re-throw TRPCError as-is
        if (error instanceof TRPCError) {
          throw error;
        }

        const errorMessage = (error as Error).message;

        // Check for authentication errors
        if (
          errorMessage.toLowerCase().includes('invalid_token') ||
          errorMessage.toLowerCase().includes('token expired') ||
          errorMessage.toLowerCase().includes('unauthorized')
        ) {
          throwSandboxAuthError();
        }

        return {
          error: { message: errorMessage },
          filename,
          success: false,
        } as ExportAndUploadFileResult;
      }
    }),

  /**
   * The files in a conversation's temporary sandbox, for the Files panel —
   * or that the sandbox is gone. Read through the topic's own session, so the
   * tree is this conversation's and no other's. A conversation that keeps its
   * files on the drive is browsed through `sandboxStorage` instead.
   */
  // A listing runs a command in the sandbox — it can keep one alive or start
  // one — so it is gated like the other sandbox calls, even as a query.
  listEphemeralSandboxFiles: marketToolWriteProcedure
    .input(z.object({ topicId: z.string().min(1) }))
    .query(async ({ input: { topicId }, ctx }): Promise<EphemeralSandboxFilesResult> => {
      const { placement, service } = await openTopicSandbox(ctx, topicId, { activity: 'viewer' });
      if (placement.mode !== 'ephemeral') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This conversation keeps its files on the drive',
        });
      }

      const result = await listEphemeralSandboxFiles({
        activity: await redisService.ephemeralSandbox.read(ctx.userId, topicId),
        callTool: (toolName, params) => service.callTool(toolName, params),
        topicId,
      }).catch((error: Error) => {
        log('listEphemeralSandboxFiles failed for topic %s: %O', topicId, error);
        // Same re-auth contract as execInSandbox and exportAndUploadFile: an
        // expired Market sign-in must reach the client as UNAUTHORIZED.
        if (error instanceof EphemeralSandboxListError && isSandboxAuthError(error.providerError)) {
          throwSandboxAuthError();
        }
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: error.message,
        });
      });

      return result;
    }),
});
