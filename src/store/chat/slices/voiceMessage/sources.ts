import type {
  ContextSelection,
  ConversationContext,
  CreateMessageParams,
  PageSelection,
  UploadFileItem,
  VoiceMessageRecording,
} from '@lobechat/types';

import { fileService } from '@/services/file';
import { getOptimisticMessageMedia } from '@/store/chat/slices/agentRun/actions/entries/conversationLifecycle/optimisticMessageMedia';
import { fileChatSelectors } from '@/store/file/slices/chat/selectors';
import { getFileStoreState, useFileStore } from '@/store/file/store';
import { UPLOAD_STATUS_SET } from '@/types/files/upload';

import type { PendingUploadItemState, VoiceMessageUploadState } from './initialState';

export interface VoiceMessageSendOptions {
  context: ConversationContext;
  messageId: string;
  signal: AbortSignal;
}

export type VoiceMessageSend = (
  file: UploadFileItem,
  options: VoiceMessageSendOptions,
) => Promise<void>;

export interface PendingUploadAttempt {
  abortController: AbortController;
  context: ConversationContext;
  /** False once the message was cancelled or a newer attempt took over. */
  isCurrent: () => boolean;
  messageId: string;
  setProgress: (state: Pick<VoiceMessageUploadState, 'items' | 'progress'>) => void;
}

/** How a pending-upload message's files upload, how it shows meanwhile, and how it is sent. */
export interface PendingUploadSource {
  /** The optimistic row's content, rendered from local copies of the files. */
  createLocalMessage: (
    messageId: string,
  ) => Pick<
    CreateMessageParams,
    'audioList' | 'content' | 'editorData' | 'fileList' | 'imageList' | 'metadata' | 'videoList'
  >;
  /** Stop uploads still running and clean up files not yet handed to the transaction. */
  discardUploads?: () => Promise<void>;
  /** Recorded on the upload state so the UI knows which surface shows it. */
  kind?: VoiceMessageUploadState['kind'];
  /** Operation label. */
  label: string;
  /** Drop local resources once the message no longer needs them. */
  release?: () => void;
  send: (files: UploadFileItem[], options: VoiceMessageSendOptions) => Promise<void>;
  /** Upload (or wait for) every file; rejects when one fails. */
  upload: (attempt: PendingUploadAttempt) => Promise<UploadFileItem[]>;
}

const getAbortError = () => new DOMException('Message upload was cancelled', 'AbortError');

export const createVoiceRecordingSource = (
  messageId: string,
  recording: VoiceMessageRecording,
  send: VoiceMessageSend,
): PendingUploadSource => {
  const previewUrl = URL.createObjectURL(recording.file);
  const audioMetadata = {
    codec: recording.codec,
    durationMs: recording.durationMs,
    mimeType: recording.mimeType,
  };

  return {
    createLocalMessage: () => ({
      audioList: [
        { ...audioMetadata, alt: recording.file.name, id: `${messageId}_audio`, url: previewUrl },
      ],
      content: '',
    }),
    label: 'Upload Voice Message',
    release: () => URL.revokeObjectURL(previewUrl),
    send: (files, options) => send(files[0], options),
    upload: async ({ abortController, context, isCurrent, setProgress }) => {
      const result = await getFileStoreState().uploadWithProgress({
        abortController,
        conversationAgentId: context.agentId,
        file: recording.file,
        owner: { type: 'message' },
        fileMetadata: audioMetadata,
        uploadId: messageId,
        onStatusUpdate: (event) => {
          if (event.type !== 'updateFile' || !isCurrent() || !event.value.uploadState) return;

          setProgress({ progress: event.value.uploadState.progress });
        },
      });

      if (!result) throw new Error('Voice message upload did not return a file');

      return [
        {
          audioMetadata,
          file: recording.file,
          fileUrl: result.url,
          id: result.id,
          status: 'success',
        },
      ];
    },
  };
};

/** File-store key a composer message's uploads move to while it is sent. */
export const pendingMessageUploadKey = (messageId: string) => `pendingMessage_${messageId}`;

const isFailedUpload = (file: Pick<UploadFileItem, 'status'>) =>
  file.status === 'error' || file.status === 'cancelled';

/**
 * One percentage for an upload chip's whole journey. The chip reports hashing (`pending`),
 * then the transfer (`uploading`) each from 0 to 100, then server-side processing; a ring that
 * restarted per step would read as going backwards.
 */
export const getChipUploadPercent = (file: Pick<UploadFileItem, 'status' | 'uploadState'>) => {
  const step = Math.min(100, Math.max(0, file.uploadState?.progress ?? 0));

  switch (file.status) {
    case 'pending': {
      return Math.round(step * 0.1);
    }
    case 'uploading': {
      return Math.round(10 + step * 0.85);
    }
    case 'processing': {
      return 95;
    }
    case 'success': {
      return 100;
    }
    default: {
      return 0;
    }
  }
};

/**
 * Per-attachment progress of a pending message. Chips and the row's attachment ids are matched
 * by position: a retried chip replaces the failed one in place under a new id, while the row
 * keeps the ids it was first rendered with.
 */
export const getPendingUploadProgress = (
  files: Pick<UploadFileItem, 'status' | 'uploadState'>[],
  localIds: string[],
): Pick<VoiceMessageUploadState, 'items' | 'progress'> => {
  const items: Record<string, PendingUploadItemState> = {};
  let total = 0;

  files.forEach((file, index) => {
    const progress = getChipUploadPercent(file);
    total += progress;
    const id = localIds[index];
    if (!id) return;

    items[id] = {
      progress,
      status: isFailedUpload(file) ? 'failed' : file.status === 'success' ? 'done' : 'uploading',
    };
  });

  return { items, progress: files.length > 0 ? Math.round(total / files.length) : 0 };
};

export interface SendComposerUploadMessageParams {
  content: string;
  context: ConversationContext;
  contextSelections?: ContextSelection[];
  editorData?: Record<string, any>;
  /** Composer chips the message carries, in composer order; some may still be uploading. */
  fileIds: string[];
  pageSelections?: PageSelection[];
  send: (files: UploadFileItem[], options: VoiceMessageSendOptions) => Promise<void>;
  /** File-store key the chips are taken from (the composer's). */
  uploadContextKey: string;
}

export const createComposerUploadSource = (
  messageId: string,
  {
    content,
    contextSelections,
    editorData,
    fileIds,
    pageSelections,
    send,
    uploadContextKey,
  }: Omit<SendComposerUploadMessageParams, 'context'>,
): PendingUploadSource => {
  const uploadKey = pendingMessageUploadKey(messageId);
  const listUploads = () => fileChatSelectors.chatUploadFileList(uploadKey)(getFileStoreState());

  getFileStoreState().takeChatUploadFiles(uploadContextKey, fileIds, uploadKey);
  let lastUploads = listUploads();
  // The ids the conversation row is rendered with, matched to chips by position.
  const localIds = lastUploads.map((file) => file.id);

  const metadata =
    contextSelections?.length || pageSelections?.length
      ? {
          ...(contextSelections?.length ? { contextSelections } : undefined),
          ...(pageSelections?.length ? { pageSelections } : undefined),
        }
      : undefined;

  /** `retrying`: failed chips whose retry has not put a new chip in their place yet. */
  const waitForUploads = (attempt: PendingUploadAttempt, retrying: Set<string>) =>
    new Promise<UploadFileItem[]>((resolve, reject) => {
      const { signal } = attempt.abortController;
      let unsubscribe = () => {};
      const cleanup = () => {
        unsubscribe();
        signal.removeEventListener('abort', check);
      };

      function check() {
        if (!attempt.isCurrent()) {
          cleanup();
          reject(getAbortError());
          return;
        }

        const uploads = listUploads();
        if (uploads.length > 0) lastUploads = uploads;
        attempt.setProgress(getPendingUploadProgress(uploads, localIds));
        if (uploads.some((file) => UPLOAD_STATUS_SET.has(file.status) || retrying.has(file.id)))
          return;

        cleanup();
        const failed = uploads.find(isFailedUpload);
        // A chip that left without a file (a refused retry) would silently drop an attachment.
        if (failed || uploads.length < localIds.length) {
          reject(new Error(failed?.error || 'Attachment upload failed'));
          return;
        }

        resolve(uploads);
      }

      unsubscribe = useFileStore.subscribe(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });

  return {
    createLocalMessage: () => ({
      content,
      editorData,
      ...getOptimisticMessageMedia(
        lastUploads.map((file, index) => ({ ...file, id: localIds[index] ?? file.id })),
      ),
      ...(metadata ? { metadata } : {}),
    }),
    discardUploads: async () => {
      const store = getFileStoreState();
      await Promise.all(
        listUploads().map(async (file) => {
          // Removing a chip still uploading cancels its transfer.
          if (file.status !== 'success') return store.removeChatUploadFile(uploadKey, file.id);

          // An upload that matched an existing file reuses its row, which another message may
          // still reference.
          store.dispatchChatUploadFileList(uploadKey, { id: file.id, type: 'removeFile' });
          await fileService.removeUnreferencedFile(file.id);
        }),
      );
    },
    kind: 'attachments',
    label: 'Upload Message Attachments',
    release: () => getFileStoreState().clearChatUploadFileList(uploadKey),
    send,
    upload: async (attempt) => {
      const store = getFileStoreState();
      const failed = listUploads().filter(isFailedUpload);
      if (failed.some((file) => file.retryable === false || !file.agentId))
        throw new Error(failed.find((file) => file.error)?.error || 'Attachment cannot be retried');

      // A retry uploads only what failed, each in its original place.
      for (const file of failed) {
        void store.retryChatUploadFile(uploadKey, file.id).catch((error: unknown) => {
          console.error('[PendingUploadMessage] Failed to retry an attachment:', error);
        });
      }

      const uploads = await waitForUploads(attempt, new Set(failed.map((file) => file.id)));
      // The transaction owns the uploaded files from here; the chips are no longer needed.
      store.clearChatUploadFileList(uploadKey);
      return uploads;
    },
  };
};
