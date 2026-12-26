import type {
  CreateAssistantMessageOptions,
  MessageTransport,
  QueryMessagesInput,
  QueryMessagesOptions,
  RuntimeMessageRef,
  RuntimeToolMessage,
  UpdateToolMessageInput,
} from '@lobechat/agent-runtime';
import { omitToolWorkRegistration } from '@lobechat/agent-runtime';
import type {
  ChatMessagePluginError,
  CreateMessageParams,
  ModelReasoning,
  UIChatMessage,
  UpdateMessageParams,
} from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';

import { type MessageBatchOperation, messageService } from '@/services/message';
import {
  mergeStoredReasonings,
  mergeStoredToolPayloads,
  selectOmittedReasoningIds,
  selectProjectedToolIds,
  type StoredToolPayload,
} from '@/services/message/hydrateProjectedTools';
import type { ChatStore } from '@/store/chat/store';

/**
 * A row as the server returns it after a context compression: the summary row's
 * `compressedMessages` are already parsed for display, so a multi-step assistant
 * turn is one `assistantGroup` keyed by its first assistant, its later steps live
 * only in `children`, and their tool results are folded into each block's `tools`.
 */
interface DisplayNode {
  children?: DisplayBlock[];
  compressedMessages?: DisplayNode[];
  id: string;
  members?: DisplayNode[];
}

interface DisplayBlock {
  content?: string | null;
  council?: DisplayNode[];
  id: string;
  metadata?: Record<string, any> | null;
  tools?: { result?: { content?: string | null; id?: string } | null; result_msg_id?: string }[];
}

const findInBlocks = (blocks: DisplayBlock[], id: string): RuntimeMessageRef | undefined => {
  for (const block of blocks) {
    if (block.id === id) {
      return { content: block.content, id, metadata: block.metadata, role: 'assistant' };
    }

    const tool = block.tools?.find((item) => (item.result_msg_id ?? item.result?.id) === id);
    if (tool) return { content: tool.result?.content, id, parentId: block.id, role: 'tool' };

    const member = block.council && findInDisplayNodes(block.council, id);
    if (member) return member;
  }
};

/**
 * Depth-first, so an id resolves to the row a flat search would have found first.
 * An id that is nowhere stays unresolved: the `call_llm` parent preflight must
 * still reject a parent that was really deleted.
 */
const findInDisplayNodes = (nodes: DisplayNode[], id: string): RuntimeMessageRef | undefined => {
  for (const node of nodes) {
    if (node.id === id) return node;

    const nested =
      (node.compressedMessages && findInDisplayNodes(node.compressedMessages, id)) ||
      (node.children && findInBlocks(node.children, id)) ||
      (node.members && findInDisplayNodes(node.members, id));
    if (nested) return nested;
  }
};

/** Client message adapter backed by the optimistic chat store. */
export class ClientMessageTransport implements MessageTransport {
  /** Stored tool payloads refilled for this run — see `withStoredProjections`. */
  private readonly storedToolPayloads = new Map<string, StoredToolPayload>();
  /** Stored reasoning objects refilled for this run when switching from Gateway to client mode. */
  private readonly storedReasonings = new Map<string, ModelReasoning>();

  constructor(
    private readonly get: () => ChatStore,
    private readonly messageKey: string,
    private readonly operationId: string,
  ) {}

  async createAssistantMessage(
    params: CreateMessageParams,
    options?: CreateAssistantMessageOptions,
  ): Promise<RuntimeMessageRef> {
    const operation = this.get().operations[this.operationId];
    if (!operation) throw new Error(`Operation not found: ${this.operationId}`);

    const { agentId, groupId, isSupervisor, scope, subAgentId, threadId, topicId } =
      operation.context;
    const effectiveAgentId = subAgentId && scope !== 'sub_agent' ? subAgentId : agentId;
    const metadata = {
      ...params.metadata,
      ...(isSupervisor && { isSupervisor: true }),
      ...(scope === 'sub_agent' && subAgentId && { scope, subAgentId }),
    };

    const message = {
      ...params,
      ...(effectiveAgentId && { agentId: effectiveAgentId }),
      ...(groupId && { groupId }),
      ...(Object.keys(metadata).length > 0 && { metadata }),
      ...(threadId && { threadId }),
      ...(topicId && { topicId }),
    };
    if (!options?.idempotencyKey) return this.createMessage(message);
    const result = await messageService.createMessage({
      ...message,
      clientId: options.idempotencyKey,
    });
    const saved = result.messages.find((row) => row.id === result.id);
    if (!saved) throw new Error('Persisted assistant is unavailable');
    if (!this.getMessages().some((row) => row.id === result.id))
      this.get().internal_dispatchMessage(
        {
          id: result.id,
          type: 'createMessage',
          value: {
            ...message,
            content: saved.content ?? '',
            metadata: saved.metadata,
            tools: saved.tools,
            reasoning: saved.reasoning,
          },
        },
        { operationId: this.operationId },
      );
    this.get().internal_confirmClientMessages([result.id]);
    return saved;
  }

  createToolMessage(params: CreateMessageParams): Promise<RuntimeMessageRef> {
    return this.createToolMessageForOperation(params, this.operationId);
  }

  createToolMessageForOperation(
    params: CreateMessageParams,
    operationId: string,
  ): Promise<RuntimeMessageRef> {
    return this.createMessage(
      {
        ...params,
        ...(params.pluginIntervention && {
          pluginIntervention: { ...params.pluginIntervention, runtimeType: 'client' },
        }),
      },
      operationId,
    );
  }

  async deleteMessage(id: string): Promise<void> {
    await this.get().optimisticDeleteMessage(id, { operationId: this.operationId });
  }

  /**
   * Also resolves rows a compression folded into the summary. The runtime keeps
   * addressing them by their own id: compression hands its latest assistant (an
   * `assistantGroup` child once parsed) to the next `call_llm` as the parent.
   */
  async findById(id: string): Promise<RuntimeMessageRef | undefined> {
    return findInDisplayNodes(this.getMessages() as DisplayNode[], id);
  }

  async getToolMessage(id: string): Promise<RuntimeToolMessage | undefined> {
    const messages = await this.withStoredProjections(this.getMessages());
    const message = messages.find((message) => message.id === id && message.role === 'tool');
    if (message?.payloadOmitted && !this.storedToolPayloads.has(id)) {
      throw new Error(`Cannot restore tool result for ${id}`);
    }
    return message;
  }

  async query(
    _params?: QueryMessagesInput,
    _options?: QueryMessagesOptions,
  ): Promise<UIChatMessage[]> {
    return (await this.withStoredProjections(this.getMessages())).map(omitToolWorkRegistration);
  }

  async update(id: string, params: Partial<UpdateMessageParams>): Promise<void> {
    const store = this.get();
    const optimisticContext = { operationId: this.operationId };

    store.internal_dispatchMessage(
      { id, type: 'updateMessage', value: params as Partial<UIChatMessage> },
      optimisticContext,
    );

    await this.persist([{ id, type: 'updateMessage', value: params }]);
  }

  async updatePluginState(id: string, state: Record<string, any>): Promise<void> {
    this.get().internal_dispatchMessage(
      { id, type: 'updateMessage', value: { pluginState: state } },
      { operationId: this.operationId },
    );

    await this.persist([{ id, type: 'updateToolMessage', value: { pluginState: state } }]);
  }

  async updateToolIntervention(id: string, intervention: Record<string, any>): Promise<void> {
    // `optimisticUpdateMessagePlugin` also mirrors the change onto the calling
    // assistant's `tools[]` entry, which is what the intervention card reads
    // once the conversation has been folded — updating only the tool row would
    // clear the state in the store while the card kept rendering.
    // The write replaces the stored intervention, so it restates who owns the row.
    await this.get().optimisticUpdateMessagePlugin(
      id,
      { intervention: { ...intervention, runtimeType: 'client' } } as any,
      { operationId: this.operationId },
    );
  }

  async updateToolMessage(id: string, params: UpdateToolMessageInput): Promise<void> {
    const store = this.get();
    const optimisticContext = { operationId: this.operationId };
    const pluginError = params.pluginError as ChatMessagePluginError | null | undefined;

    store.internal_dispatchMessage(
      {
        id,
        type: 'updateMessage',
        value: {
          content: params.content,
          metadata: params.metadata,
          pluginState: params.pluginState,
        },
      },
      optimisticContext,
    );

    if (pluginError !== undefined) {
      store.internal_dispatchMessage(
        { id, type: 'updateMessagePlugin', value: { error: pluginError } },
        optimisticContext,
      );
    }

    await this.persist([
      {
        id,
        type: 'updateToolMessage',
        value: { ...params, pluginError },
      },
    ]);
  }

  private async createMessage(
    params: CreateMessageParams,
    operationId = this.operationId,
  ): Promise<RuntimeMessageRef> {
    const store = this.get();
    const id = params.id ?? nanoid();
    const message = { ...params, id };
    const optimisticContext = { operationId };

    store.internal_dispatchMessage(
      { id, type: 'createMessage', value: { ...message } },
      optimisticContext,
      { creationOrigin: 'client' },
    );

    try {
      await this.persist([{ message, type: 'createMessage' }]);
    } catch (error) {
      const createError = new Error(`Failed to create ${params.role} message`, { cause: error });
      store.internal_dispatchMessage(
        {
          id,
          type: 'updateMessage',
          value: {
            error: {
              body: error,
              message: createError.message,
              type: ChatErrorType.CreateMessageError,
            },
          },
        },
        optimisticContext,
      );
      throw createError;
    }
    store.internal_confirmClientMessages([id]);

    return message;
  }

  async findToolMessageIdByToolCallId(
    toolCallId: string,
    parentMessageId: string,
  ): Promise<string | undefined> {
    // Deliberately the store, not the database: client rows are created
    // optimistically and may not have been persisted yet, so a DB read would
    // miss exactly the row this lookup exists to find.
    const match = this.getMessages().find(
      (message) =>
        message.role === 'tool' &&
        message.tool_call_id === toolCallId &&
        message.parentId === parentMessageId,
    );

    return match?.id;
  }

  private async persist(operations: MessageBatchOperation[]): Promise<void> {
    await messageService.batchMutateOrThrow(operations);
  }

  private getMessages(): UIChatMessage[] {
    return this.get().dbMessagesMap[this.messageKey] ?? [];
  }

  /**
   * Put the stored tool payloads and omitted reasoning back before this list
   * becomes an LLM context.
   *
   * A browser-executed run reads its history from the same store the UI
   * renders, and that store can be holding a list fetched while the read path
   * was projecting tool payloads to view models (`payloadOmitted`) — Gateway
   * mode was on for this agent when the list was cached and has since been
   * turned off, or another surface seeded the bucket. Rendering is happy with
   * the view model; the model is not, and would silently lose the tool output
   * it is supposed to reason about.
   *
   * The fetched payloads are cached per operation: a run queries once per step,
   * the map is keyed by row id and so stays valid as the conversation grows. A
   * failed tool refill leaves the row projected — a degraded context still
   * beats a step that cannot run at all. A failed reasoning refill throws
   * instead: replaying a placeholder in place of a `signature` /
   * `responseItems` block would break the provider's multi-turn contract.
   */
  private async withStoredProjections(messages: UIChatMessage[]): Promise<UIChatMessage[]> {
    const missingTools = selectProjectedToolIds(messages).filter(
      (id) => !this.storedToolPayloads.has(id),
    );
    const missingReasonings = selectOmittedReasoningIds(messages).filter(
      (id) => !this.storedReasonings.has(id),
    );

    await Promise.all([
      missingTools.length > 0
        ? messageService
            .getToolResultPayloads(missingTools)
            .then((fetched) => {
              for (const [id, payload] of Object.entries(fetched)) {
                this.storedToolPayloads.set(id, payload);
              }
            })
            .catch((error) => {
              console.error('[ClientMessageTransport] failed to restore tool payloads:', error);
            })
        : Promise.resolve(),
      missingReasonings.length > 0
        ? messageService.getReasonings(missingReasonings).then((fetched) => {
            for (const [id, reasoning] of Object.entries(fetched)) {
              this.storedReasonings.set(id, reasoning);
            }
            const unresolved = missingReasonings.filter((id) => !this.storedReasonings.has(id));
            if (unresolved.length > 0) {
              throw new Error(
                `Failed to restore omitted reasoning for ${unresolved.length} message(s) before browser execution`,
              );
            }
          })
        : Promise.resolve(),
    ]);

    const withTools = mergeStoredToolPayloads(
      messages,
      Object.fromEntries(this.storedToolPayloads),
    ).messages;
    return mergeStoredReasonings(withTools, Object.fromEntries(this.storedReasonings)).messages;
  }
}
