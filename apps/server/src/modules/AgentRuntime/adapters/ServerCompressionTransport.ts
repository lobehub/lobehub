import type {
  CompressionGroupCreateInput,
  CompressionGroupCreateResult,
  CompressionGroupFinalizeInput,
  CompressionGroupFinalizeResult,
  CompressionGroupRollbackInput,
  CompressionGroupRollbackResult,
  CompressionModelConfig,
  CompressionPrefixInstructionInput,
  CompressionPromptInput,
  CompressionPromptResult,
  CompressionTransport,
} from '@lobechat/agent-runtime';
import { resolveContextCompressionModel, USD_TO_CNY } from '@lobechat/const';
import { getModelPropertyWithFallback } from '@lobechat/model-runtime';
import { chainCompressContext, compressContextPrefixInstruction } from '@lobechat/prompts';
import type { UIChatMessage, UserSettings } from '@lobechat/types';
import { getTextInputUnitRate } from '@lobechat/utils';
import type { Pricing } from 'model-bank';

import { MessageModel } from '@/database/models/message';
import { UserModel } from '@/database/models/user';
import type { LobeChatDatabase } from '@/database/type';
import { appEnv } from '@/envs/app';
import { parseSystemAgent } from '@/server/globalConfig/parseSystemAgent';
import { MessageService } from '@/server/services/message';

import { type RunIdentity, selectRunRows } from '../runHistory';

/**
 * Server {@link CompressionTransport} adapter — owns DB-backed compression
 * group persistence and the compression prompt policy used by the server path.
 */
export class ServerCompressionTransport implements CompressionTransport {
  constructor(
    private readonly serverDB: LobeChatDatabase,
    private readonly userId: string,
    private readonly defaultWorkspaceId?: string,
    /** The run being compacted. The lists returned here become its working history. */
    private readonly run: RunIdentity = {},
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
   * Text input price from the model card, the same source usage billing reads,
   * in USD so a CNY-priced model compares with a USD-priced one. `undefined`
   * without one, e.g. a user-configured model.
   */
  async resolveInputRate({ model, provider }: CompressionModelConfig): Promise<number | undefined> {
    const pricing = await getModelPropertyWithFallback<Pricing | undefined>(
      model,
      'pricing',
      provider,
    );
    const rate = getTextInputUnitRate(pricing);
    return rate !== undefined && pricing?.currency === 'CNY' ? rate / USD_TO_CNY : rate;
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
      messages: await this.selectRows(result.messages, input),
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

    return { messages: await this.selectRows(result.messages, input) };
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

    return { messages: await this.selectRows(result.messages, input) };
  }

  private async selectRows(
    messages: UIChatMessage[] | undefined,
    { threadId, topicId }: { threadId?: string | null; topicId: string },
  ) {
    return (
      messages &&
      selectRunRows(messages, this.run, {
        loadTree: () =>
          new MessageModel(
            this.serverDB,
            this.userId,
            this.defaultWorkspaceId,
          ).queryTopicMessageTree({ threadId, topicId }),
        threadId,
      })
    );
  }

  private createService(workspaceId?: string) {
    return new MessageService(this.serverDB, this.userId, workspaceId ?? this.defaultWorkspaceId);
  }
}
