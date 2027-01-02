import type {
  CreateAssistantMessageOptions,
  MessageTransport,
  QueryMessagesInput,
  QueryMessagesOptions,
  RunIdentity,
  RuntimeMessageRef,
  RuntimeToolMessage,
  UpdateToolMessageInput,
} from '@lobechat/agent-runtime';
import { omitToolWorkRegistration } from '@lobechat/agent-runtime';
import type {
  ContextReplaySnapshot,
  CreateMessageParams,
  UIChatMessage,
  UpdateMessageParams,
} from '@lobechat/types';

import { type MessageModel } from '@/database/models/message';
import { redisService } from '@/server/services/redis';

import { RUNTIME_HISTORY_WINDOW } from '../historyWindow';
import { projectIsolatedVisitorMessages } from '../isolatedVisitorMessages';
import {
  createConversationParentMissingError,
  isMidOperationReferenceMissingError,
} from '../messagePersistErrors';
import { unwrapPgError } from '../pgError';
import { readRunHistory, selectRunRows } from '../runHistory';

/**
 * Server {@link MessageTransport} adapter — delegates to `MessageModel` (DB).
 */
export class ServerMessageTransport implements MessageTransport {
  commitContextReplay = async (id: string, snapshot: ContextReplaySnapshot) => {
    if (!this.options.userId) throw new Error('Context snapshots require a user');
    return redisService.contextReplay.commit(this.options.userId, snapshot, id);
  };
  constructor(
    private readonly messageModel: MessageModel,
    private readonly options: {
      isolatedOperationId?: string;
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
      /** The run this transport reads for: every query returns its own view of the topic. */
      run?: RunIdentity;
      userId?: string;
    } = {},
  ) {}

  /**
   * Reuses the first persisted placeholder when an at-least-once step delivery
   * retries after message creation but before the runtime state is committed.
   */
  async createAssistantMessage(
    params: CreateMessageParams,
    options?: CreateAssistantMessageOptions,
  ): Promise<RuntimeMessageRef> {
    const idempotencyKey = options?.idempotencyKey;
    const createParams = idempotencyKey ? { ...params, clientId: idempotencyKey } : params;

    try {
      return await this.messageModel.create(createParams);
    } catch (error) {
      const pgError = unwrapPgError(error);
      const isIdempotencyConflict =
        idempotencyKey &&
        pgError?.code === '23505' &&
        pgError.constraint === 'message_client_id_user_unique';

      if (!isIdempotencyConflict) throw error;

      const existingMessage = await this.messageModel.findByClientId(idempotencyKey);
      if (!existingMessage) throw error;

      return {
        agentId: existingMessage.agentId,
        createdAt: existingMessage.createdAt,
        groupId: existingMessage.groupId,
        id: existingMessage.id,
        model: existingMessage.model,
        parentId: existingMessage.parentId,
        provider: existingMessage.provider,
        role: existingMessage.role,
        threadId: existingMessage.threadId,
        topicId: existingMessage.topicId,
      };
    }
  }

  async createToolMessage(params: CreateMessageParams): Promise<RuntimeMessageRef> {
    try {
      return await this.messageModel.create({
        ...params,
        ...(params.pluginIntervention && {
          pluginIntervention: { ...params.pluginIntervention, runtimeType: 'server' },
        }),
      });
    } catch (error) {
      if (typeof params.parentId === 'string' && isMidOperationReferenceMissingError(error)) {
        throw createConversationParentMissingError(params.parentId, error);
      }
      throw error;
    }
  }

  async deleteMessage(id: string): Promise<void> {
    // Runtime cleanup path (orphaned placeholders / approval teardown). Agent-share
    // visitor turns run under the creator's identity, so the runtime must be able to
    // delete rows the creator-facing delete guard fails closed on.
    await this.messageModel.deleteMessage(id, { includeShareVisitor: true });
  }

  async queryMessageGroupIds(params: {
    threadId?: string;
    topicId: string;
  }): Promise<Map<string, string>> {
    const rows = await this.messageModel.queryTopicMessageTree(params);
    return new Map(
      rows.flatMap(({ id, messageGroupId }) => (messageGroupId ? [[id, messageGroupId]] : [])),
    );
  }

  async findToolMessageIdByToolCallId(
    toolCallId: string,
    parentMessageId: string,
  ): Promise<string | undefined> {
    // Indexed on `message_plugins_tool_call_id_idx`; the model already uses this
    // lookup for card updates, so the abort path adds no new access pattern.
    const id = await this.messageModel.findToolMessageIdByToolCallId(toolCallId, parentMessageId);
    return id ?? undefined;
  }

  async findById(id: string): Promise<RuntimeMessageRef | undefined> {
    const message = await this.messageModel.findById(id);
    return message
      ? {
          agentId: message.agentId,
          content: message.content,
          createdAt: message.createdAt,
          groupId: message.groupId,
          id: message.id,
          metadata: message.metadata,
          model: message.model,
          parentId: message.parentId,
          provider: message.provider,
          role: message.role,
          threadId: message.threadId,
          topicId: message.topicId,
        }
      : undefined;
  }

  async getToolMessage(id: string): Promise<RuntimeToolMessage | undefined> {
    const [message, plugin] = await Promise.all([
      this.messageModel.findById(id),
      this.messageModel.findMessagePlugin(id),
    ]);
    if (!message || message.role !== 'tool' || !plugin) return undefined;
    return {
      content: message.content ?? '',
      id: message.id,
      metadata: message.metadata ?? undefined,
      parentId: message.parentId,
      pluginError: plugin.error,
      pluginIntervention: plugin.intervention,
      pluginState: plugin.state,
      role: 'tool',
      tool_call_id: plugin.toolCallId,
    };
  }

  /**
   * Every server step starts with `queryStepEntryMessages`, which overwrites
   * `state.messages` from the DB (`AgentRuntimeService/messages.ts`).
   */
  readonly rehydratesAtStepEntry = true;

  async query(
    params?: QueryMessagesInput,
    options?: QueryMessagesOptions,
  ): Promise<UIChatMessage[]> {
    const { isolatedOperationId, postProcessUrl, run = {} } = this.options;
    const rows = await this.messageModel.query(
      {
        ...RUNTIME_HISTORY_WINDOW,
        ...params,
        expandPendingCompressionGroups: true,
        ...(isolatedOperationId && { skipWorks: true }),
      },
      {
        // Executors only read the operation's already-authorized topic, including
        // visitor conversations that are hidden from the creator's normal reads.
        allowShareVisitor: true,
        postProcessUrl:
          !isolatedOperationId && options?.resolveAssetUrls ? postProcessUrl : undefined,
      },
    );
    const messages = isolatedOperationId
      ? projectIsolatedVisitorMessages(rows, isolatedOperationId)
      : rows.map(omitToolWorkRegistration);

    const { threadId, topicId } = params ?? {};
    const scope = {
      loadTree: topicId
        ? () => this.messageModel.queryTopicMessageTree({ threadId, topicId })
        : undefined,
      threadId,
    };
    return options?.flatten
      ? readRunHistory(messages, run, scope)
      : selectRunRows(messages, run, scope);
  }

  async update(id: string, params: Partial<UpdateMessageParams>): Promise<void> {
    const result = await this.messageModel.update(id, params);
    if (result?.success === false) {
      throw new Error('Failed to update message');
    }
  }

  async updatePluginState(id: string, state: Record<string, any>): Promise<void> {
    await this.messageModel.updatePluginState(id, state);
  }

  async updateToolIntervention(id: string, intervention: Record<string, any>): Promise<void> {
    await this.messageModel.updateMessagePlugin(id, { intervention } as any);
  }

  async updateToolMessage(id: string, params: UpdateToolMessageInput): Promise<void> {
    const result = await this.messageModel.updateToolMessage(id, params);
    if (!result.success) {
      throw new Error('Failed to persist tool result');
    }
  }
}
