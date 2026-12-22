import { isOfficialProvider, OFFICIAL_PROVIDER_DISABLE_ERROR } from '@lobechat/business-const';
import { isFullAccessApiKey } from '@lobechat/const/apiKeyScope';
import {
  HETEROGENEOUS_PROVIDER_BINDING_AGENT_TYPES,
  type HeterogeneousProviderBindingRuntime,
  resolveHeterogeneousProviderBinding,
} from '@lobechat/heterogeneous-agents';
import { RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { ModelProvider } from 'model-bank/modelProvider';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { AiModelModel } from '@/database/models/aiModel';
import { AiProviderModel } from '@/database/models/aiProvider';
import { OAuthHandoffModel } from '@/database/models/oauthHandoff';
import { UserModel } from '@/database/models/user';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { getLLMConfig } from '@/envs/llm';
import { publicProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { initModelRuntimeForRequest } from '@/server/modules/AgentRuntime/llmRelay/oneShot';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { getUserScopedAiProviderRuntimeState } from '@/server/services/aiProviderAccess';
import {
  exchangeLobeBaseOAuthCode,
  LobeBaseOAuthExchangeError,
  resolveLobeBaseOAuthBaseUrl,
} from '@/server/services/lobebaseOAuth';
import { after } from '@/server/utils/scheduleAfterResponse';
import { type AiProviderDetailItem, type AiProviderRuntimeState } from '@/types/aiProvider';
import {
  CreateAiProviderSchema,
  UpdateAiProviderConfigSchema,
  UpdateAiProviderSchema,
} from '@/types/aiProvider';
import { type ProviderConfig } from '@/types/user/settings';

const logLobeBaseOAuth = debug('lobe-server:lobebase-oauth');

const LOBEBASE_DESKTOP_HANDOFF_CLIENT = 'lobebase-desktop';

const exchangeLobeBaseOAuthCodeSchema = z.object({
  callbackUrl: z.string().url().max(2048),
  code: z.string().min(1).max(512),
  codeVerifier: z.string().min(43).max(128),
});

const submitLobeBaseOAuthHandoffSchema = z
  .object({
    code: z.string().min(1).max(512).optional(),
    error: z.string().min(1).max(512).optional(),
    state: z.string().regex(/^[\w-]{16,128}$/, 'Invalid OAuth state format'),
  })
  .refine((value) => Boolean(value.code || value.error), {
    message: 'Either code or error must be provided',
  });

const publicHandoffProcedure = publicProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;

  return opts.next({
    ctx: {
      oauthHandoffModel: new OAuthHandoffModel(ctx.serverDB),
    },
  });
});

const aiProviderProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;

  const { aiProvider } = await getServerGlobalConfig();

  const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
  return opts.next({
    ctx: {
      aiInfraRepos: new AiInfraRepos(
        ctx.serverDB,
        ctx.userId,
        aiProvider as Record<string, ProviderConfig>,
        ctx.workspaceId ?? undefined,
      ),
      aiModelModel: new AiModelModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
      aiProviderModel: new AiProviderModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
      gateKeeper,
      userModel: new UserModel(ctx.serverDB, ctx.userId),
    },
  });
});

const resolveProviderBindingAgentTypes = (
  state: AiProviderRuntimeState,
): Record<string, string[]> =>
  Object.fromEntries(
    state.enabledAiProviders.map(({ id }) => [
      id,
      HETEROGENEOUS_PROVIDER_BINDING_AGENT_TYPES.filter(
        (agentType) =>
          !!resolveHeterogeneousProviderBinding({
            agentType,
            apiConfig: { model: '__capability_probe__', providerId: id },
            providerEnabled: true,
            runtimeConfig: state.runtimeConfig[id],
          }).resolution,
      ),
    ]),
  );

/**
 * A provider error keeps its reason under `error.message` (e.g. a device-only provider
 * checked from the CLI with no tab to run it); the type alone does not tell the user what to do.
 */
const formatConnectivityError = (error: any): string => {
  const errorType = error?.errorType || error?.type;
  const reason = typeof error?.error?.message === 'string' ? error.error.message : undefined;

  if (errorType) return reason ? `${errorType}: ${reason}` : errorType;
  if (typeof error === 'string') return error;

  return error?.message || (typeof error === 'object' ? JSON.stringify(error) : String(error));
};

export const aiProviderRouter = router({
  checkProviderConnectivity: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .input(
      z.object({
        id: z.string(),
        model: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Get the provider detail to find checkModel
      const detail = await ctx.aiInfraRepos.getAiProviderDetail(
        input.id,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );

      // Providers without chat models verify the key through the runtime's
      // credential check instead of a chat round-trip, unless a model is asked for.
      const checkMode =
        detail?.settings?.checkMode ??
        getDefaultModelProviderList().find((card) => card.id === input.id)?.settings?.checkMode;
      if (checkMode === 'credentials' && !input.model) {
        try {
          // Credential checks call the provider from the server; they are never relayed to a device.
          const modelRuntime = await initModelRuntimeFromDB(
            ctx.serverDB,
            ctx.userId,
            input.id,
            ctx.workspaceId ?? undefined,
          );
          const result = await modelRuntime.checkCredentials();
          if (!result) {
            return { error: 'This provider does not support a credential check.', ok: false };
          }

          return { ok: true, ...result };
        } catch (error: any) {
          const errorType: string | undefined = error?.errorType || error?.type;
          return { error: formatConnectivityError(error), errorType, ok: false };
        }
      }

      const model = input.model || detail?.checkModel;
      if (!model) {
        return { error: 'No check model configured. Use --model to specify one.', ok: false };
      }

      try {
        // A device-only provider is checked through the requesting tab
        // (one-shot relay); from the CLI it has no tab and reports so.
        const modelRuntime = await initModelRuntimeForRequest(ctx.serverDB, ctx.userId, input.id, {
          workspaceId: ctx.workspaceId ?? undefined,
        });

        const response = await modelRuntime.chat(
          {
            messages: [{ content: 'Hi', role: 'user' }],
            model,
            stream: false,
            temperature: 0,
          },
          {
            metadata: { trigger: RequestTrigger.Api },
          },
        );

        // If we get a response without error, connectivity is ok. A relayed
        // call always streams: the device's provider error arrives as an
        // `error` event in the body rather than as the status.
        if (response.ok) {
          const body = await response.text();
          const relayedError = /^event: error\ndata: (.*)$/m.exec(body);
          if (relayedError) return { error: relayedError[1], model, ok: false };

          return { model, ok: true };
        }

        const errorBody = await response.text();
        return { error: errorBody, model, ok: false, status: response.status };
      } catch (error: any) {
        return { error: formatConnectivityError(error), model, ok: false };
      }
    }),

  createAiProvider: aiProviderProcedure
    .use(withScopedPermission('ai_provider:create'))
    .input(CreateAiProviderSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const data = await ctx.aiProviderModel.create(input, ctx.gateKeeper.encrypt);
        return data?.id;
      } catch (error: any) {
        const pgErrorCode = error?.cause?.cause?.code || error?.cause?.code || error?.code;
        if (pgErrorCode === '23505') {
          throw new TRPCError({
            code: 'CONFLICT',
            message: `Provider "${input.id}" already exists`,
          });
        }
        throw error;
      }
    }),

  exchangeLobeBaseOAuthCode: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(exchangeLobeBaseOAuthCodeSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const exchanged = await exchangeLobeBaseOAuthCode({
          baseUrl: getLLMConfig().LOBEBASE_OAUTH_BASE_URL,
          callbackUrl: input.callbackUrl,
          code: input.code,
          codeVerifier: input.codeVerifier,
        });

        // Persist the minted Gateway API key directly into encrypted keyVaults
        // without returning the plaintext secret back to the browser.
        await ctx.aiProviderModel.updateConfig(
          ModelProvider.LobeBase,
          { keyVaults: { apiKey: exchanged.key } },
          ctx.gateKeeper.encrypt,
          KeyVaultsGateKeeper.getUserKeyVaults,
        );
        await ctx.aiProviderModel.toggleProviderEnabled(ModelProvider.LobeBase, true);

        logLobeBaseOAuth(
          'Saved LobeBase OAuth key for user=%s workspace=%s keyId=%s orgId=%s',
          ctx.userId,
          ctx.workspaceId ?? 'personal',
          exchanged.keyId ?? 'unknown',
          exchanged.organizationId ?? 'unknown',
        );

        return {
          keyId: exchanged.keyId,
          keyName: exchanged.keyName,
          organizationId: exchanged.organizationId,
          organizationName: exchanged.organizationName,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        if (error instanceof LobeBaseOAuthExchangeError) {
          const code =
            error.status === 400
              ? 'BAD_REQUEST'
              : error.status === 403
                ? 'FORBIDDEN'
                : error.status === 429
                  ? 'TOO_MANY_REQUESTS'
                  : 'INTERNAL_SERVER_ERROR';
          throw new TRPCError({
            cause: error,
            code,
            message: error.description || error.errorCode,
          });
        }
        logLobeBaseOAuth('[aiProvider:exchangeLobeBaseOAuthCode] unexpected error: %O', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to complete LobeBase authorization',
        });
      }
    }),

  getAiProviderById: aiProviderProcedure
    .input(z.object({ id: z.string() }))

    .query(async ({ input, ctx }): Promise<AiProviderDetailItem | undefined> => {
      const detail = await ctx.aiInfraRepos.getAiProviderDetail(
        input.id,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );

      // restricted API keys must not exfiltrate decrypted provider credentials
      if (detail && ctx.apiKeyScopes !== undefined && !isFullAccessApiKey(ctx.apiKeyScopes)) {
        return { ...detail, keyVaults: undefined };
      }

      return detail;
    }),

  getAiProviderList: aiProviderProcedure.query(async ({ ctx }) => {
    return await ctx.aiInfraRepos.getAiProviderList();
  }),

  getAiProviderRuntimeState: aiProviderProcedure
    .input(z.object({ isLogin: z.boolean().optional() }))
    .query(async ({ ctx }): Promise<AiProviderRuntimeState> => {
      const [scopedState, modelReasoningConfigs] = await Promise.all([
        getUserScopedAiProviderRuntimeState(ctx.userId, () =>
          ctx.aiInfraRepos.getAiProviderRuntimeState(KeyVaultsGateKeeper.getUserKeyVaults),
        ),
        // Loaded here rather than in the shared runtime-state loader: only the
        // client model list needs it, and server-side callers skip the query
        ctx.aiModelModel.getAllModelReasoningConfigs(),
      ]);
      const state = { ...scopedState, modelReasoningConfigs };
      const providerBindingAgentTypes = resolveProviderBindingAgentTypes(state);

      // restricted API keys must not exfiltrate decrypted provider credentials
      if (ctx.apiKeyScopes !== undefined && !isFullAccessApiKey(ctx.apiKeyScopes)) {
        return {
          ...state,
          providerBindingAgentTypes,
          runtimeConfig: Object.fromEntries(
            Object.entries(state.runtimeConfig).map(([id, config]) => [
              id,
              { ...config, keyVaults: {} },
            ]),
          ),
        };
      }

      return { ...state, providerBindingAgentTypes };
    }),

  getLobeBaseOAuthConfig: aiProviderProcedure.query(() => ({
    authorizeBaseUrl: resolveLobeBaseOAuthBaseUrl(getLLMConfig().LOBEBASE_OAUTH_BASE_URL),
  })),

  /**
   * Narrow credential-bearing endpoint for Desktop-local heterogeneous-agent
   * bindings. Desktop main calls this with the current OIDC identity and no
   * workspace scope — provider binding is personal-agent/local-execution only
   * (`selectRuntimeType` rejects API-mode runs for workspace agents, even for
   * the author who can spawn them in-process) — and
   * renderer IPC receives only the provider/model reference. `enabledModels`
   * makes Desktop main the authority on model availability instead of the
   * renderer's possibly stale store state.
   */
  getProviderBindingRuntime: aiProviderProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }): Promise<HeterogeneousProviderBindingRuntime> => {
      const state = await getUserScopedAiProviderRuntimeState(ctx.userId, () =>
        ctx.aiInfraRepos.getAiProviderRuntimeState(KeyVaultsGateKeeper.getUserKeyVaults),
      );
      const enabled = state.enabledAiProviders.some(({ id }) => id === input.id);
      const runtimeConfig = state.runtimeConfig[input.id];
      const enabledModels = state.enabledAiModels
        .filter((model) => model.providerId === input.id)
        .map(
          ({ abilities, contextWindowTokens, displayName, id, maxOutput, providerId, type }) => ({
            abilities: {
              reasoning: abilities.reasoning,
              vision: abilities.vision,
            },
            contextWindowTokens,
            displayName,
            id,
            maxOutput,
            providerId,
            type,
          }),
        );

      if (ctx.apiKeyScopes !== undefined && !isFullAccessApiKey(ctx.apiKeyScopes)) {
        return {
          enabled,
          enabledModels,
          runtimeConfig: runtimeConfig ? { ...runtimeConfig, keyVaults: {} } : undefined,
        };
      }

      return { enabled, enabledModels, runtimeConfig };
    }),

  // Provider rows carry workspace-shared credentials and the model-layer where is
  // workspace-wide, so destructive/config writes are Admin-or-higher in workspace mode
  // (the workspace provider settings UI is likewise admin-only).
  removeAiProvider: aiProviderProcedure
    .use(withScopedPermission('ai_provider:delete'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiProviderModel.delete(input.id);
    }),

  submitLobeBaseOAuthHandoff: publicHandoffProcedure
    .input(submitLobeBaseOAuthHandoffSchema)
    .mutation(async ({ input, ctx }) => {
      const payload = input.code
        ? { code: input.code, state: input.state }
        : { error: input.error, state: input.state };

      const created = await ctx.oauthHandoffModel.create({
        client: LOBEBASE_DESKTOP_HANDOFF_CLIENT,
        id: input.state,
        payload,
      });

      if (!created) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Authorization handoff state already exists',
        });
      }

      after(async () => {
        await ctx.oauthHandoffModel.cleanupExpired();
      });

      return { success: true };
    }),

  toggleProviderEnabled: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .input(
      z.object({
        enabled: z.boolean(),
        id: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (isOfficialProvider(input.id) && input.enabled === false) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: OFFICIAL_PROVIDER_DISABLE_ERROR,
        });
      }

      return ctx.aiProviderModel.toggleProviderEnabled(input.id, input.enabled);
    }),

  updateAiProvider: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(
      z.object({
        id: z.string(),
        value: UpdateAiProviderSchema,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.aiProviderModel.update(input.id, input.value);
    }),

  updateAiProviderConfig: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .use(requireWorkspaceRoleWhenScoped('admin'))
    .input(
      z.object({
        id: z.string(),
        value: UpdateAiProviderConfigSchema,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.aiProviderModel.updateConfig(
        input.id,
        input.value,
        ctx.gateKeeper.encrypt,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );
    }),

  updateAiProviderOrder: aiProviderProcedure
    .use(withScopedPermission('ai_provider:update'))
    .input(
      z.object({
        sortMap: z.array(
          z.object({
            id: z.string(),
            sort: z.number(),
          }),
        ),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.aiProviderModel.updateOrder(input.sortMap);
    }),
});

export type AiProviderRouter = typeof aiProviderRouter;
