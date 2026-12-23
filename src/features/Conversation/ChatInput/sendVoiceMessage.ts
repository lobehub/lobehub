import type {
  ContextSelection,
  ConversationContext,
  PageSelection,
  SendMessageParams,
  UploadFileItem,
} from '@lobechat/types';

import type { DraftGitSendResult } from '@/features/ChatInput/ControlBar/DraftGit/prepareSend';

type SendMessage = (
  params: SendMessageParams & { conversationContext?: ConversationContext },
) => Promise<void>;

interface SendVoiceMessageOptions {
  context?: ConversationContext;
  optimisticUserMessageId?: string;
  /**
   * Run before anything is dispatched — the composer's send-time git step for a
   * new topic. `ok: false` (cancelled or failed) rejects the send, which keeps
   * the recording as a retryable failed turn.
   */
  prepare?: () => Promise<DraftGitSendResult>;
  signal?: AbortSignal;
  /**
   * Resolve the turn text from the uploaded recording. Runtimes that cannot take audio input
   * (heterogeneous agents) send the transcript as the message content instead of an audio-only turn.
   */
  transcribe?: (file: UploadFileItem, signal?: AbortSignal) => Promise<string>;
}

const getAbortError = (signal: AbortSignal) =>
  signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Message send was cancelled', 'AbortError');

export interface UploadedTurn {
  contextSelections?: ContextSelection[];
  editorData?: Record<string, any>;
  files: UploadFileItem[];
  message: string;
  pageSelections?: PageSelection[];
}

/**
 * Dispatch a turn whose files finished uploading after the message was already shown (a voice
 * recording, or a composer message sent while its attachments uploaded). Resolves once the
 * conversation lifecycle owns the turn — persisted, or queued — and rejects otherwise, so the
 * caller keeps the files and the message stays retryable.
 */
export const sendUploadedTurn = (
  sendMessage: SendMessage,
  { contextSelections, editorData, files, message, pageSelections }: UploadedTurn,
  options: Pick<SendVoiceMessageOptions, 'context' | 'optimisticUserMessageId' | 'signal'> & {
    prepared?: DraftGitSendResult;
  } = {},
) => {
  const { context, optimisticUserMessageId, prepared, signal } = options;
  if (signal?.aborted) return Promise.reject(getAbortError(signal));

  return new Promise<void>((resolve, reject) => {
    let accepted = false;

    void sendMessage({
      ...(contextSelections?.length ? { contextSelections } : {}),
      ...(editorData ? { editorData } : {}),
      files,
      message,
      onMessageAccepted: () => {
        accepted = true;
        resolve();
      },
      ...(prepared?.ok
        ? {
            firstSendWorktree: prepared.firstSendWorktree,
            newTopicWorkingDirectory: prepared.newTopicWorkingDirectory,
            onMessagePersisted: prepared.onMessagePersisted,
          }
        : {}),
      ...(pageSelections?.length ? { pageSelections } : {}),
      preserveComposer: true,
      ...(context ? { conversationContext: context } : {}),
      ...(optimisticUserMessageId ? { optimisticUserMessageId } : {}),
      ...(signal ? { signal } : {}),
    }).then(
      () => {
        if (accepted) return;

        reject(signal?.aborted ? getAbortError(signal) : new Error('Message was not accepted'));
      },
      (error) => {
        if (accepted) return;

        reject(signal?.aborted ? getAbortError(signal) : error);
      },
    );
  });
};

/**
 * Dispatch a voice turn (audio-only, or its transcript when `transcribe` is given) and retain the recording until the conversation lifecycle owns it
 * as either a persisted user message or a queued turn.
 */
export const sendVoiceMessage = async (
  sendMessage: SendMessage,
  file: UploadFileItem,
  options: SendVoiceMessageOptions = {},
) => {
  const { context, optimisticUserMessageId, prepare, signal, transcribe } = options;
  if (signal?.aborted) throw getAbortError(signal);

  const message = transcribe ? await transcribe(file, signal) : '';
  if (signal?.aborted) throw getAbortError(signal);

  // After transcription, the last step that can fail before dispatch: a retry
  // after a failed transcript must still find the branch pick unspent and no
  // worktree made for it.
  const prepared = prepare ? await prepare() : undefined;
  if (prepared && !prepared.ok)
    throw new Error('Voice message was not sent: git step did not complete');
  if (signal?.aborted) throw getAbortError(signal);

  return sendUploadedTurn(
    sendMessage,
    { files: [file], message },
    { context, optimisticUserMessageId, prepared, signal },
  );
};
