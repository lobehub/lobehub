import type { ChatStreamPayload } from '@lobechat/model-runtime';
import { parseClaudeModelId } from '@lobechat/model-runtime/providers/anthropic/modelId';
import { normalizeAnthropicToolSchema } from '@lobechat/model-runtime/utils/anthropicToolSchema';
import type { ProviderConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';

import { AiInfraRepos } from '@/database/repositories/aiInfra';
import type { LobeChatDatabase } from '@/database/type';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { getUserScopedAiProviderRuntimeState } from '@/server/services/aiProviderAccess';

import { BaseService } from '../common/base.service';
import { ApiException } from '../common/errors';

/** A chat model as the OpenAI / Anthropic compatible endpoints name it. */
export interface GatewayModel {
  contextWindowTokens?: number;
  displayName: string;
  /** `<provider>/<model>`, the id clients send back as `model`. */
  id: string;
  maxOutput?: number;
  model: string;
  provider: string;
  releasedAt?: string;
}

export const gatewayModelId = (provider: string, model: string) => `${provider}/${model}`;

/**
 * The model side of the OpenAI / Anthropic compatible endpoints: which chat
 * models the caller can reach, which one a requested id names, and one call to
 * it. Models run with the caller's own provider settings and credits, exactly
 * as in the chat UI; nothing is stored as a conversation.
 */
export class ModelGatewayService extends BaseService {
  constructor(db: LobeChatDatabase, userId: string | null, workspaceId?: string) {
    super(db, userId, workspaceId);
  }

  private get caller(): string {
    if (!this.userId) throw new ApiException(401, 'unauthorized', 'Authentication required');
    return this.userId;
  }

  /**
   * Providers only the caller's device reaches (a local Ollama, a private base
   * URL with the LLM relay on). A server-side API call cannot reach them.
   */
  private async deviceOnlyProviders(providers: Iterable<string>) {
    const userId = this.caller;
    const relayed = await Promise.all(
      [...providers].map(async (provider) =>
        (await resolveProviderRelay({
          db: this.db,
          provider,
          userId,
          workspaceId: this.workspaceId,
        }))
          ? provider
          : undefined,
      ),
    );
    return new Set(relayed.filter((provider): provider is string => !!provider));
  }

  /** The enabled chat models of the caller's enabled providers, in the model picker's order. */
  async listChatModels(): Promise<GatewayModel[]> {
    const userId = this.caller;
    const { aiProvider } = await getServerGlobalConfig();
    const repos = new AiInfraRepos(
      this.db,
      userId,
      aiProvider as Record<string, ProviderConfig>,
      this.workspaceId,
    );
    const { enabledAiModels, enabledAiProviders } = await getUserScopedAiProviderRuntimeState(
      userId,
      () => repos.getAiProviderRuntimeState(),
    );
    const enabledProviders = new Set(enabledAiProviders.map(({ id }) => id));
    const models = enabledAiModels.filter(
      (model) => model.type === 'chat' && enabledProviders.has(model.providerId),
    );
    const deviceOnly = await this.deviceOnlyProviders(new Set(models.map((m) => m.providerId)));

    return models
      .filter((model) => !deviceOnly.has(model.providerId))
      .map((model) => ({
        contextWindowTokens: model.contextWindowTokens,
        displayName: model.displayName || model.id,
        id: gatewayModelId(model.providerId, model.id),
        maxOutput: model.maxOutput,
        model: model.id,
        provider: model.providerId,
        releasedAt: model.releasedAt,
      }));
  }

  /**
   * `<provider>/<model>` names one model; a bare model id (as Claude Code or
   * an SDK default sends) takes the first enabled provider that offers it.
   */
  async findModel(requested: string): Promise<GatewayModel | undefined> {
    const models = await this.listChatModels();
    return (
      models.find((model) => model.id === requested) ??
      models.find((model) => model.model === requested)
    );
  }

  /** The model a request names, refused before anything is spent when the caller may not use it. */
  async resolveModel(requested: string): Promise<GatewayModel> {
    const model = await this.findModel(requested);
    if (!model) {
      throw new ApiException(
        404,
        'not_found',
        `The model '${requested}' does not exist or is not enabled. List the available ids with GET /v1/models.`,
      );
    }
    const permission = await this.resolveOperationPermission('AI_MODEL_INVOKE', {
      targetModelId: model.model,
    });
    if (!permission.isPermitted) {
      throw new ApiException(
        403,
        'forbidden',
        permission.message || 'You are not allowed to use this model',
      );
    }
    return model;
  }

  /** Run one turn and hand back the runtime's protocol stream (billing and usage hooks run as it is read). */
  async invoke(
    target: GatewayModel,
    payload: Omit<ChatStreamPayload, 'model'>,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const userId = this.caller;
    const runtime = await initModelRuntimeFromDB(
      this.db,
      userId,
      target.provider,
      this.workspaceId,
    );
    // Claude rejects some JSON Schema keywords other providers accept.
    const tools = parseClaudeModelId(target.model)
      ? payload.tools?.map((tool) => ({
          ...tool,
          function: {
            ...tool.function,
            parameters: normalizeAnthropicToolSchema(tool.function.parameters),
          },
        }))
      : payload.tools;
    const response = await runtime.chat(
      { ...payload, model: target.model, stream: true, tools },
      { metadata: { trigger: RequestTrigger.Api }, signal, user: userId },
    );
    if (!response.body) throw new Error('Model runtime returned an empty stream');
    return response.body;
  }
}
