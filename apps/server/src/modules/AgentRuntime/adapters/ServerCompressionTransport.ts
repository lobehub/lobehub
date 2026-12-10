import type {
  CompressionGroupCreateInput,
  CompressionGroupCreateResult,
  CompressionGroupFinalizeInput,
  CompressionGroupFinalizeResult,
  CompressionGroupRollbackInput,
  CompressionGroupRollbackResult,
  CompressionModelConfig,
  CompressionModelRates,
  CompressionPrefixInstructionInput,
  CompressionPromptInput,
  CompressionPromptResult,
  CompressionTransport,
} from '@lobechat/agent-runtime';
import { resolveContextCompressionModel, USD_TO_CNY } from '@lobechat/const';
import { getModelPropertyWithFallback } from '@lobechat/model-runtime';
import { chainCompressContext, compressContextPrefixInstruction } from '@lobechat/prompts';
import type { UserSettings } from '@lobechat/types';
import {
  getCachedTextInputUnitRate,
  getTextInputUnitRate,
  getTextOutputUnitRate,
  getWriteCacheInputUnitRate,
} from '@lobechat/utils';
import type { Pricing } from 'model-bank';

import { UserModel } from '@/database/models/user';
import type { LobeChatDatabase } from '@/database/type';
import { appEnv } from '@/envs/app';
import { parseSystemAgent } from '@/server/globalConfig/parseSystemAgent';
import { MessageService } from '@/server/services/message';

/**
 * Server {@link CompressionTransport} adapter — owns DB-backed compression
 * group persistence and the compression prompt policy used by the server path.
 */
export class ServerCompressionTransport implements CompressionTransport {
  constructor(
    private readonly serverDB: LobeChatDatabase,
    private readonly userId: string,
    private readonly defaultWorkspaceId?: string,
  ) {}

  async buildPrompt(input: CompressionPromptInput): Promise<CompressionPromptResult> {
    const payload = chainCompressContext(input.messages, input.existingSummary, {
      hasKeptRecentHistory: input.hasKeptRecentHistory,
    });
    return { messages: payload.messages! };
  }

  buildPrefixInstruction(input: CompressionPrefixInstructionInput): string {
    return compressContextPrefixInstruction(input);
  }

  /**
   * A cold-cache compression rewrites the whole history as fresh input, so it
   * runs on the user's 上下文压缩 service model (following their Flash tier by
   * default) instead of the run's own, usually pricier, model. Without a user
   * pick it takes the deployment's `SYSTEM_AGENT`, then the code default.
   */
  async resolveModel(): Promise<CompressionModelConfig | undefined> {
    const settings = await new UserModel(this.serverDB, this.userId).getUserSettings();
    const { model, provider } = resolveContextCompressionModel(
      settings?.systemAgent as UserSettings['systemAgent'] | undefined,
      parseSystemAgent(appEnv.SYSTEM_AGENT).contextCompression,
    );

    return { model, provider };
  }

  /**
   * Text prices from the model card, the same source usage billing reads,
   * normalized to USD so a CNY-priced model compares with a USD-priced one.
   * `undefined` without an input and output price, e.g. a user-configured model.
   */
  async resolveRates({
    model,
    provider,
  }: CompressionModelConfig): Promise<CompressionModelRates | undefined> {
    const pricing = await getModelPropertyWithFallback<Pricing | undefined>(
      model,
      'pricing',
      provider,
    );
    const toUsd = (rate: number | undefined) =>
      rate !== undefined && pricing?.currency === 'CNY' ? rate / USD_TO_CNY : rate;
    const input = toUsd(getTextInputUnitRate(pricing));
    const output = toUsd(getTextOutputUnitRate(pricing));
    if (input === undefined || output === undefined) return undefined;

    const cacheRead = toUsd(getCachedTextInputUnitRate(pricing));
    const cacheWrite = toUsd(getWriteCacheInputUnitRate(pricing));
    return {
      ...(cacheRead !== undefined && { cacheRead }),
      ...(cacheWrite !== undefined && { cacheWrite }),
      input,
      output,
    };
  }

  async createGroup(input: CompressionGroupCreateInput): Promise<CompressionGroupCreateResult> {
    const service = this.createService(input.workspaceId);
    const result = await service.createCompressionGroup(input.topicId, input.messageIds, {
      agentId: input.agentId,
      groupId: input.groupId,
      sourceGroupIds: input.sourceGroupIds,
      threadId: input.threadId,
      topicId: input.topicId,
    } as any);

    return {
      existingSummary: result.existingSummary,
      messageGroupId: result.messageGroupId,
      messages: result.messages,
      messagesToSummarize: result.messagesToSummarize,
    };
  }

  async finalizeGroup(
    input: CompressionGroupFinalizeInput,
  ): Promise<CompressionGroupFinalizeResult> {
    const service = this.createService(input.workspaceId);
    const result = await service.finalizeCompression(input.messageGroupId, input.content, {
      agentId: input.agentId,
      groupId: input.groupId,
      sourceGroupIds: input.sourceGroupIds,
      threadId: input.threadId,
      topicId: input.topicId,
    } as any);

    return {
      messages: result.messages,
    };
  }

  async rollbackGroup(
    input: CompressionGroupRollbackInput,
  ): Promise<CompressionGroupRollbackResult> {
    const service = this.createService(input.workspaceId);
    const result = await service.cancelCompression(input.messageGroupId, {
      agentId: input.agentId,
      groupId: input.groupId,
      threadId: input.threadId,
      topicId: input.topicId,
    } as any);

    return { messages: result.messages };
  }

  private createService(workspaceId?: string) {
    return new MessageService(this.serverDB, this.userId, workspaceId ?? this.defaultWorkspaceId);
  }
}
