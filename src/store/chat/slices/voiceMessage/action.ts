import type {
  ConversationContext,
  CreateMessageParams,
  UIChatMessage,
  UploadFileItem,
  VoiceMessageRecording,
} from '@lobechat/types';
import { generateEntityId } from '@lobechat/utils';
import { produce } from 'immer';
import type { StoreApi } from 'zustand';

import { fileService } from '@/services/file';
import { QUEUE_BLOCKING_OPERATION_TYPES } from '@/store/chat/slices/operation/types';
import type { ChatStore } from '@/store/chat/store';
import { isLocalOnlyMessage, LOCAL_MESSAGE_SCOPE } from '@/store/chat/utils/localMessages';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import type { StoreSetter } from '@/store/types';

import type { VoiceMessageUploadError, VoiceMessageUploadState } from './initialState';
import {
  createComposerUploadSource,
  createVoiceRecordingSource,
  type PendingUploadSource,
  type SendComposerUploadMessageParams,
  type VoiceMessageSend,
  type VoiceMessageSendOptions,
} from './sources';
import { MessageUploadOwnership } from './uploadOwnership';

export type { SendComposerUploadMessageParams, VoiceMessageSend, VoiceMessageSendOptions };

export interface SendVoiceMessageParams {
  canSend: (context: ConversationContext) => boolean;
  context: ConversationContext;
  recording: VoiceMessageRecording;
  send: VoiceMessageSend;
}

/**
 * A user message shown in the conversation before its files finished uploading: a voice
 * recording, or a composer message sent while its attachments were still uploading. The
 * `source` says how its files upload and how it is sent; the transaction owns the optimistic
 * row, ordering, retry and cancellation for both.
 */
interface VoiceMessageTransaction {
  abortController: AbortController;
  canSend: (context: ConversationContext) => boolean;
  context: ConversationContext;
  discardPromise?: Promise<void>;
  messageId: string;
  operationId: string;
  ownership: MessageUploadOwnership;
  predecessorOperationIds: string[];
  runPromise?: Promise<void>;
  source: PendingUploadSource;
  startedAt: number;
}

const mediaIdsOf = (message: UIChatMessage) => [
  ...(message.audioList ?? []).map((item) => item.id),
  ...(message.fileList ?? []).map((item) => item.id),
  ...(message.imageList ?? []).map((item) => item.id),
  ...(message.videoList ?? []).map((item) => item.id),
];

type Setter = StoreSetter<ChatStore>;

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unknown voice message error';

export class VoiceMessageActionImpl {
  readonly #api: StoreApi<ChatStore>;
  readonly #get: () => ChatStore;
  readonly #set: Setter;
  readonly #transactions = new Map<string, VoiceMessageTransaction>();

  constructor(set: Setter, get: () => ChatStore, api: StoreApi<ChatStore>) {
    this.#api = api;
    this.#get = get;
    this.#set = set;
  }

  #createLocalMessage = (transaction: VoiceMessageTransaction): CreateMessageParams => {
    const { metadata, ...content } = transaction.source.createLocalMessage(transaction.messageId);

    return {
      ...content,
      agentId: transaction.context.agentId,
      groupId: transaction.context.groupId,
      metadata: { ...metadata, scope: LOCAL_MESSAGE_SCOPE },
      role: 'user',
      threadId: transaction.context.threadId,
      topicId: transaction.context.topicId ?? undefined,
    };
  };

  #deleteLocalMessage = (transaction: VoiceMessageTransaction) => {
    this.#get().internal_dispatchMessage(
      { id: transaction.messageId, type: 'deleteMessage' },
      { conversationContext: transaction.context },
    );
  };

  #deleteUploadState = (messageId: string) => {
    this.#set(
      (state) => {
        if (!state.voiceMessageUploadMap[messageId]) return state;

        const voiceMessageUploadMap = { ...state.voiceMessageUploadMap };
        delete voiceMessageUploadMap[messageId];
        return { voiceMessageUploadMap };
      },
      false,
      `voiceMessage/deleteUploadState/${messageId}`,
    );
  };

  #discardTransaction = (transaction: VoiceMessageTransaction): Promise<void> => {
    if (transaction.discardPromise) return transaction.discardPromise;
    if (this.#transactions.get(transaction.messageId) !== transaction) return Promise.resolve();

    const discardPromise = this.#performDiscardTransaction(transaction);
    transaction.discardPromise = discardPromise;
    return discardPromise;
  };

  #performDiscardTransaction = async (transaction: VoiceMessageTransaction) => {
    const uploadedFiles = transaction.ownership.getPending();
    this.#transactions.delete(transaction.messageId);
    transaction.abortController.abort(
      new DOMException('Voice message upload was cancelled', 'AbortError'),
    );

    let discardOutcome: 'accepted' | 'discarded' = 'discarded';
    try {
      [discardOutcome] = await Promise.all([
        transaction.ownership.discard(),
        transaction.source.discardUploads?.(),
      ]);
    } catch (error) {
      console.error('[VoiceMessage] Failed to discard an uploaded file:', error);
    }

    if (
      discardOutcome !== 'accepted' ||
      !uploadedFiles ||
      this.#shouldDeleteAcceptedPreview(transaction, uploadedFiles)
    ) {
      this.#deleteLocalMessage(transaction);
    } else {
      this.#promoteAdoptedMessage(transaction);
    }
    this.#deleteUploadState(transaction.messageId);
    transaction.source.release?.();
  };

  #ensureLocalMessage = (transaction: VoiceMessageTransaction) => {
    const messages = this.#get().dbMessagesMap[messageMapKey(transaction.context)] ?? [];
    if (messages.some((message) => message.id === transaction.messageId)) return;

    this.#get().internal_dispatchMessage(
      {
        id: transaction.messageId,
        type: 'createMessage',
        value: this.#createLocalMessage(transaction),
      },
      { conversationContext: transaction.context },
      { creationOrigin: 'client' },
    );
  };

  #moveLocalMessage = (
    transaction: VoiceMessageTransaction,
    sourceContext: ConversationContext,
  ) => {
    const sourceKey = messageMapKey(sourceContext);
    const targetKey = messageMapKey(transaction.context);
    const sourceMessage = this.#get().dbMessagesMap[sourceKey]?.find(
      (message) => message.id === transaction.messageId,
    );
    if (!sourceMessage) return;

    const targetMessages = this.#get().dbMessagesMap[targetKey] ?? [];
    if (!targetMessages.some((message) => message.id === transaction.messageId)) {
      this.#get().replaceMessages(
        [
          ...targetMessages,
          {
            ...sourceMessage,
            agentId: transaction.context.agentId,
            groupId: transaction.context.groupId,
            threadId: transaction.context.threadId ?? undefined,
            topicId: transaction.context.topicId ?? undefined,
          },
        ],
        { action: 'voiceMessage/moveLocalMessage', context: transaction.context },
      );
    }

    this.#get().internal_dispatchMessage(
      { id: transaction.messageId, type: 'deleteMessage' },
      { conversationContext: sourceContext },
    );
  };

  #getBlockingOperationIds = (transaction: VoiceMessageTransaction) => {
    const contextKey = messageMapKey(transaction.context);
    const contextOperationIds = this.#get().operationsByContext[contextKey] ?? [];
    const ownIndex = contextOperationIds.indexOf(transaction.operationId);

    const contextBlockers = contextOperationIds.filter((operationId, index) => {
      if (operationId === transaction.operationId) return false;

      const operation = this.#get().operations[operationId];
      if (
        !operation ||
        operation.status !== 'running' ||
        !QUEUE_BLOCKING_OPERATION_TYPES.includes(operation.type)
      )
        return false;

      // A later pending-upload message must not make an earlier one wait for it. Earlier uploads
      // do block, which gives such messages FIFO semantics even when their upload speeds differ.
      if (operation.type === 'uploadVoiceMessage' && ownIndex >= 0 && index > ownIndex)
        return false;

      return true;
    });

    const predecessorBlockers = transaction.predecessorOperationIds.filter((operationId) => {
      const operation = this.#get().operations[operationId];

      return (
        operation?.status === 'running' && QUEUE_BLOCKING_OPERATION_TYPES.includes(operation.type)
      );
    });

    return [...new Set([...predecessorBlockers, ...contextBlockers])];
  };

  #waitForTurn = (transaction: VoiceMessageTransaction) => {
    if (this.#getBlockingOperationIds(transaction).length === 0) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const { signal } = transaction.abortController;
      let settleScheduled = false;
      let unsubscribe = () => {};

      const cleanup = () => {
        unsubscribe();
        signal.removeEventListener('abort', check);
      };
      const rejectIfCancelled = () => {
        if (!this.#isCurrent(transaction) || signal.aborted) {
          cleanup();
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('Voice message was cancelled', 'AbortError'),
          );
          return true;
        }

        return false;
      };

      const settle = () => {
        settleScheduled = false;
        if (rejectIfCancelled()) return;

        if (this.#getBlockingOperationIds(transaction).length === 0) {
          cleanup();
          resolve();
        }
      };

      const check = () => {
        if (rejectIfCancelled()) return;

        // Topic creation completes the parent operation immediately before starting the child
        // runtime. Recheck in a microtask so the voice turn cannot slip through that handoff gap.
        if (this.#getBlockingOperationIds(transaction).length === 0 && !settleScheduled) {
          settleScheduled = true;
          queueMicrotask(settle);
        }
      };

      unsubscribe = this.#api.subscribe(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  };

  #renewOperation = (transaction: VoiceMessageTransaction) => {
    const { abortController, operationId } = this.#get().startOperation({
      context: { ...transaction.context, messageId: transaction.messageId },
      label: transaction.source.label,
      type: 'uploadVoiceMessage',
    });

    transaction.abortController = abortController;
    transaction.operationId = operationId;
    this.#get().onOperationCancel(operationId, () => this.#discardTransaction(transaction));
  };

  #failTransaction = (
    transaction: VoiceMessageTransaction,
    error: VoiceMessageUploadError,
    cause?: unknown,
  ) => {
    if (this.#transactions.get(transaction.messageId) !== transaction) return;

    // The formal send lifecycle adopts this row and removes it from its `finally` block when the
    // request fails. Restore the same local-only preview so upload/send failures remain playable
    // and retryable. Checking the captured conversation bucket prevents duplicate rows.
    this.#ensureLocalMessage(transaction);
    const current = this.#get().voiceMessageUploadMap[transaction.messageId];
    this.#setUploadState(transaction.messageId, {
      error,
      // Which attachments failed stays visible on the failed message.
      ...(current?.items && { items: current.items }),
      progress: current?.progress ?? 0,
      status: 'failed',
    });
    this.#get().failOperation(transaction.operationId, {
      message: cause ? getErrorMessage(cause) : `Voice message ${error}`,
      type: `voice_message_${error}`,
    });
  };

  #shouldDeleteAcceptedPreview = (
    transaction: VoiceMessageTransaction,
    uploadedFiles: UploadFileItem[],
  ) => {
    const uploadedIds = new Set(uploadedFiles.map((file) => file.id));
    const references = (message: UIChatMessage) =>
      !!message.files?.some((id) => uploadedIds.has(id)) ||
      mediaIdsOf(message).some((id) => uploadedIds.has(id));
    const messages = this.#get().dbMessagesMap[messageMapKey(transaction.context)] ?? [];
    const optimisticMessage = messages.find((message) => message.id === transaction.messageId);
    const wasAdoptedBySendLifecycle =
      !!optimisticMessage && mediaIdsOf(optimisticMessage).some((id) => uploadedIds.has(id));
    // An upload that matched an existing file reuses its id, so an older message may name the
    // same file; only a row made since this message was sent can be its persisted copy.
    const hasPersistedReplacement = messages.some(
      (message) =>
        message.id !== transaction.messageId &&
        (message.createdAt ?? 0) >= transaction.startedAt &&
        references(message),
    );

    return !wasAdoptedBySendLifecycle || hasPersistedReplacement;
  };

  /**
   * Turn an adopted row into an ordinary persisted message.
   *
   * The send lifecycle keeps the local-only scope on the row it adopts, so a server snapshot that
   * lands before the turn is persisted cannot drop it while the upload is active. Once the upload
   * state is gone that scope means "drop me": `replaceMessages` keeps local rows only while their
   * upload is tracked. A full snapshot carries the server copy and replaces the row anyway, but a
   * gateway `message_patch` never repeats an unchanged user row — the client re-submits its own
   * bucket, and the still-local row would vanish mid-run.
   */
  #promoteAdoptedMessage = (transaction: VoiceMessageTransaction) => {
    const messages = this.#get().dbMessagesMap[messageMapKey(transaction.context)] ?? [];
    if (
      !messages.some(
        (message) => message.id === transaction.messageId && isLocalOnlyMessage(message),
      )
    )
      return;

    // `updateMessage` deep-merges and cannot delete a key, so swap the row in the full bucket.
    this.#get().internal_dispatchMessage(
      {
        type: 'updateMessages',
        value: messages.map((message) => {
          if (message.id !== transaction.messageId) return message;

          const { scope: _scope, ...metadata } = message.metadata ?? {};
          return { ...message, metadata };
        }),
      },
      { conversationContext: transaction.context },
    );
  };

  #finishTransaction = (transaction: VoiceMessageTransaction, uploadedFiles: UploadFileItem[]) => {
    if (this.#transactions.get(transaction.messageId) !== transaction) return;

    this.#transactions.delete(transaction.messageId);
    // Queue acceptance never adopts the local row, so remove that preview immediately. A normal
    // send updates the row to the uploaded files first; keep it until the persisted server
    // snapshot arrives, unless that replacement is already in the bucket.
    if (this.#shouldDeleteAcceptedPreview(transaction, uploadedFiles)) {
      this.#deleteLocalMessage(transaction);
    } else {
      this.#promoteAdoptedMessage(transaction);
    }
    this.#deleteUploadState(transaction.messageId);
    transaction.source.release?.();
    this.#get().completeOperation(transaction.operationId);
  };

  #isCurrent = (transaction: VoiceMessageTransaction) =>
    this.#transactions.get(transaction.messageId) === transaction;

  #executeTransaction = async (transaction: VoiceMessageTransaction) => {
    const attemptId = transaction.ownership.beginAttempt();
    let phase: VoiceMessageUploadError = 'upload';

    try {
      let uploadedFiles = transaction.ownership.getPending();
      if (!uploadedFiles) {
        this.#setUploadState(transaction.messageId, { progress: 0, status: 'uploading' });

        const isCurrentAttempt = () =>
          transaction.ownership.isCurrent(attemptId) &&
          this.#isCurrent(transaction) &&
          !transaction.abortController.signal.aborted;
        const files = await transaction.source.upload({
          abortController: transaction.abortController,
          context: transaction.context,
          isCurrent: isCurrentAttempt,
          messageId: transaction.messageId,
          setProgress: (state) => {
            if (!isCurrentAttempt()) return;
            this.#setUploadState(transaction.messageId, { ...state, status: 'uploading' });
          },
        });

        if (!(await transaction.ownership.ownUploaded(attemptId, files))) return;
        uploadedFiles = files;
      }

      if (!this.#isCurrent(transaction) || transaction.abortController.signal.aborted) return;

      if (!transaction.canSend(transaction.context)) {
        this.#failTransaction(transaction, 'unsupported');
        return;
      }

      phase = 'send';
      this.#setUploadState(transaction.messageId, { progress: 100, status: 'sending' });

      // Keep the optimistic transcript and model input in the same order. The upload operation is
      // a queue barrier for later composer sends; this transaction waits for older turns and then
      // invokes the formal lifecycle, which ignores its own barrier.
      await this.#waitForTurn(transaction);

      if (!this.#isCurrent(transaction) || transaction.abortController.signal.aborted) return;
      if (!transaction.canSend(transaction.context)) {
        this.#failTransaction(transaction, 'unsupported');
        return;
      }

      const sendPromise = transaction.source.send(uploadedFiles, {
        context: transaction.context,
        messageId: transaction.messageId,
        signal: transaction.abortController.signal,
      });
      transaction.ownership.trackSend(uploadedFiles, sendPromise);
      try {
        await sendPromise;
        transaction.ownership.accept(uploadedFiles);
      } finally {
        transaction.ownership.finishSend(sendPromise);
      }

      this.#finishTransaction(transaction, uploadedFiles);
    } catch (error) {
      if (!this.#isCurrent(transaction) || transaction.abortController.signal.aborted) return;

      this.#failTransaction(transaction, phase, error);
    }
  };

  #runTransaction = (transaction: VoiceMessageTransaction) => {
    if (transaction.runPromise) return transaction.runPromise;

    const runPromise = this.#executeTransaction(transaction);
    transaction.runPromise = runPromise;
    void runPromise.then(
      () => {
        if (transaction.runPromise === runPromise) transaction.runPromise = undefined;
      },
      () => {
        if (transaction.runPromise === runPromise) transaction.runPromise = undefined;
      },
    );

    return runPromise;
  };

  #setUploadState = (messageId: string, value: VoiceMessageUploadState) => {
    const transaction = this.#transactions.get(messageId);
    if (!transaction) return;

    const kind = transaction.source.kind;
    this.#set(
      (state) => ({
        voiceMessageUploadMap: {
          ...state.voiceMessageUploadMap,
          [messageId]: kind ? { ...value, kind } : value,
        },
      }),
      false,
      `voiceMessage/setUploadState/${messageId}/${value.status}`,
    );
  };

  cancelVoiceMessage = async (messageId: string) => {
    const transaction = this.#transactions.get(messageId);
    if (!transaction) return;

    const operation = this.#get().operations[transaction.operationId];
    if (operation && operation.status !== 'cancelled' && operation.status !== 'completed') {
      this.#get().cancelOperation(transaction.operationId, 'Voice message cancelled');
    }

    await this.#discardTransaction(transaction);
  };

  retryVoiceMessage = (messageId: string) => {
    const transaction = this.#transactions.get(messageId);
    const uploadState = this.#get().voiceMessageUploadMap[messageId];
    if (!transaction || transaction.runPromise || uploadState?.status !== 'failed') return;

    this.#renewOperation(transaction);
    this.#ensureLocalMessage(transaction);
    void this.#runTransaction(transaction);
  };

  disposeVoiceMessages = () => {
    const transactions = [...this.#transactions.values()];
    this.#transactions.clear();

    for (const transaction of transactions) {
      transaction.abortController.abort(new DOMException('Chat store was reset', 'AbortError'));
      // Uploads are discarded before release drops what is left of them.
      const discardUploads = transaction.source.discardUploads?.();
      transaction.source.release?.();
      void Promise.all([transaction.ownership.discard(), discardUploads]).catch((error) => {
        console.error('[VoiceMessage] Failed to clean up an uploaded file during reset:', error);
      });
    }
  };

  moveVoiceMessages = (sourceContext: ConversationContext, targetContext: ConversationContext) => {
    const sourceKey = messageMapKey(sourceContext);
    const targetKey = messageMapKey(targetContext);
    if (sourceKey === targetKey) return;

    const transactions = [...this.#transactions.values()].filter(
      (transaction) => messageMapKey(transaction.context) === sourceKey,
    );
    if (transactions.length === 0) return;

    for (const transaction of transactions) {
      transaction.context = { ...targetContext };
    }

    this.#set(
      produce((state: ChatStore) => {
        for (const transaction of transactions) {
          const operation = state.operations[transaction.operationId];
          if (!operation || operation.status !== 'running') continue;

          state.operationsByContext[sourceKey] = (
            state.operationsByContext[sourceKey] ?? []
          ).filter((operationId) => operationId !== transaction.operationId);
          const targetOperationIds = state.operationsByContext[targetKey] ?? [];
          if (!targetOperationIds.includes(transaction.operationId)) {
            state.operationsByContext[targetKey] = [...targetOperationIds, transaction.operationId];
          }
          operation.context = {
            ...targetContext,
            messageId: transaction.messageId,
          };
        }
      }),
      false,
      `voiceMessage/moveTransactions/${sourceKey}/${targetKey}`,
    );

    for (const transaction of transactions) {
      this.#moveLocalMessage(transaction, sourceContext);
    }
  };

  #startTransaction = ({
    canSend,
    context,
    source,
  }: {
    canSend: (context: ConversationContext) => boolean;
    context: ConversationContext;
    source: (messageId: string) => PendingUploadSource;
  }) => {
    if (!canSend(context)) return;

    // The server accepts caller-provided message ids and validates the canonical
    // `msg_*` entity shape. Reuse that final id from the first optimistic frame.
    const messageId = generateEntityId('messages');
    const transactionSource = source(messageId);
    const predecessorOperationIds = (
      this.#get().operationsByContext[messageMapKey(context)] ?? []
    ).filter((operationId) => {
      const operation = this.#get().operations[operationId];

      return (
        operation?.status === 'running' && QUEUE_BLOCKING_OPERATION_TYPES.includes(operation.type)
      );
    });
    const { abortController, operationId } = this.#get().startOperation({
      context: { ...context, messageId },
      label: transactionSource.label,
      type: 'uploadVoiceMessage',
    });
    const transaction: VoiceMessageTransaction = {
      abortController,
      canSend,
      context,
      messageId,
      operationId,
      ownership: new MessageUploadOwnership((id) => fileService.removeUnreferencedFile(id)),
      predecessorOperationIds,
      source: transactionSource,
      startedAt: Date.now(),
    };
    this.#transactions.set(messageId, transaction);
    this.#get().onOperationCancel(operationId, () => this.#discardTransaction(transaction));

    this.#ensureLocalMessage(transaction);
    this.#setUploadState(messageId, { progress: 0, status: 'uploading' });

    void this.#runTransaction(transaction);

    return messageId;
  };

  /**
   * Send a composer message whose attachments are still uploading: it shows in the
   * conversation at once from the local previews, and is sent once every upload succeeds.
   * The in-flight uploads are handed over from the composer (`takeChatUploadFiles`), so the
   * composer can be cleared immediately. A failed upload leaves the message failed, to retry
   * or discard like a voice message.
   */
  sendComposerUploadMessage = ({ context, ...params }: SendComposerUploadMessageParams) =>
    this.#startTransaction({
      canSend: () => true,
      context,
      source: (messageId) => createComposerUploadSource(messageId, params),
    });

  sendVoiceMessage = ({ canSend, context, recording, send }: SendVoiceMessageParams) =>
    this.#startTransaction({
      canSend,
      context,
      source: (messageId) => createVoiceRecordingSource(messageId, recording, send),
    });
}

export type VoiceMessageAction = Pick<VoiceMessageActionImpl, keyof VoiceMessageActionImpl>;
