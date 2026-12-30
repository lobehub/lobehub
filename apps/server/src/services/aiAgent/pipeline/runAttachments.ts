import type { ChatAudioItem, ChatFileItem, ChatVideoItem, FileAccessScope } from '@lobechat/types';
import debug from 'debug';

import type { VisitorFileOwner } from '@/database/utils/visitorFile';
import { DocumentService } from '@/server/services/document';
import { FileService } from '@/server/services/file';
import { resolveAttachmentsByFileIds } from '@/server/services/file/resolveAttachments';

import { ingestAttachment } from '../ingestAttachment';
import type { InternalExecAgentParams } from '../types';
import type { TurnSetupDeps } from './turnSetup';

const log = debug('lobe-server:ai-agent-service');

export interface RunAttachments {
  audioList?: ChatAudioItem[];
  fileIds?: string[];
  fileList?: ChatFileItem[];
  imageList?: Array<{ alt: string; id: string; url: string }>;
  videoList?: ChatVideoItem[];
  warnings: string[];
}

/**
 * Resolve a run's attachments into the lists the message + context layers
 * consume. This is the single standard ingestion path shared by BOTH branches
 * of {@link AiAgentService.execAgent} — the heterogeneous-agent branch (which
 * returns early) and the normal agent branch — so neither hand-rolls its own
 * upload.
 *
 * Two sources are merged:
 * - `files`: raw buffers / URLs delivered by bot/IM channels (Slack, Telegram,
 *   …). These have never touched our storage, so they're uploaded to S3 here.
 * - `attachedFileIds`: already-uploaded ids (the SPA gateway path). Resolved to
 *   signed URLs and classified via {@link resolveAttachmentsByFileIds}.
 *
 * Per-file ingestion failures are collected into `warnings` and never thrown,
 * so a single bad attachment can't block the run (the text prompt still works).
 */
export const resolveRunAttachments = async (
  deps: TurnSetupDeps,
  {
    attachedFileIds,
    attachmentOwner,
    fileAccessScope,
    files,
    throwIfAborted,
  }: {
    attachedFileIds?: string[];
    attachmentOwner?: VisitorFileOwner;
    fileAccessScope: FileAccessScope;
    files?: InternalExecAgentParams['files'];
    throwIfAborted: (stage: string) => Promise<void>;
  },
): Promise<RunAttachments> => {
  const warnings: string[] = [];
  let fileIds: string[] | undefined;
  let imageList: Array<{ alt: string; id: string; url: string }> | undefined;
  let videoList: ChatVideoItem[] | undefined;
  let audioList: ChatAudioItem[] | undefined;
  let fileList: ChatFileItem[] | undefined;

  // Upload raw bot/IM files to S3 and classify them (image / video / audio / document).
  if (!attachmentOwner && files && files.length > 0) {
    fileIds = [];
    imageList = [];
    videoList = [];
    audioList = [];
    fileList = [];
    const fileService = new FileService(deps.db, deps.userId, deps.workspaceId);
    const documentService = new DocumentService(deps.db, deps.userId, deps.workspaceId);

    for (const file of files) {
      await throwIfAborted('file upload');

      try {
        const result = await ingestAttachment(file, fileService, deps.userId, deps.workspaceId);
        fileIds.push(result.fileId);

        if (result.isImage) {
          imageList.push({
            alt: file.name || 'image',
            id: result.fileId,
            url: result.resolvedUrl,
          });
          continue;
        }

        if (result.isVideo) {
          videoList.push({
            alt: file.name || 'video',
            id: result.fileId,
            url: result.resolvedUrl,
          });
          continue;
        }

        if (result.isAudio) {
          audioList.push({
            alt: file.name || 'audio',
            id: result.fileId,
            url: result.resolvedUrl,
          });
          continue;
        }

        // Non-image / non-video / non-audio: parse file content into the documents table so
        // the MessageContentProcessor can inject it via filesPrompts(). Mirrors
        // what the web upload path does, ensuring bot-uploaded PDFs / text /
        // JSON / .skill files are actually visible to the LLM (instead of
        // being silently uploaded but never read).
        let content: string | undefined;
        try {
          const document = await documentService.parseFile(result.fileId);
          content = document.content ?? undefined;
        } catch (parseError) {
          log(
            'execAgent: parseFile failed for %s (fileId=%s): %O',
            file.name,
            result.fileId,
            parseError,
          );
          warnings.push(
            `File "${file.name || 'unknown'}" was uploaded but its contents could not be extracted.`,
          );
        }

        fileList.push({
          content,
          fileType: file.mimeType ?? 'application/octet-stream',
          id: result.fileId,
          name: file.name ?? 'file',
          size: file.size ?? 0,
          url: result.resolvedUrl || '',
        });
      } catch (error) {
        log('execAgent: failed to ingest file %s: %O', file.name || file.url, error);
        // A quota rejection is actionable, so name it rather than leaving the
        // sender to guess why every attachment silently vanished.
        warnings.push(
          (error as { code?: string })?.code === 'FORBIDDEN'
            ? `File "${file.name || 'unknown'}" was skipped: storage limit reached.`
            : `File "${file.name || 'unknown'}" could not be uploaded and was skipped.`,
        );
      }
    }

    if (fileIds.length > 0) {
      log(
        'execAgent: uploaded %d files to S3 (%d images, %d videos, %d audios, %d documents)',
        fileIds.length,
        imageList.length,
        videoList.length,
        audioList.length,
        fileList.length,
      );
    }
    if (imageList.length === 0) imageList = undefined;
    if (videoList.length === 0) videoList = undefined;
    if (audioList.length === 0) audioList = undefined;
    if (fileList.length === 0) fileList = undefined;
  }

  // Attach already-uploaded files referenced by fileIds (e.g. SPA Gateway mode).
  // These files are already in the `files` table; resolve URLs + classify, and
  // merge into the imageList/videoList/fileList passed to the LLM and stored
  // as message relations via messagesFiles.
  if (attachedFileIds && attachedFileIds.length > 0) {
    await throwIfAborted('file resolution');

    try {
      // Only the admitted ids use the visitor's file identity, never the run's tools or topic.
      const { userId, workspaceId } = attachmentOwner ?? deps;
      const resolved = await resolveAttachmentsByFileIds({
        db: deps.db,
        fileAccessScope,
        fileIds: attachedFileIds,
        userId,
        visitorOwned: !!attachmentOwner,
        workspaceId,
      });

      warnings.push(...resolved.warnings);

      if (resolved.orderedFileIds.length > 0) {
        fileIds = [...(fileIds ?? []), ...resolved.orderedFileIds];

        if (resolved.imageList.length > 0) {
          imageList = [...(imageList ?? []), ...resolved.imageList];
        }
        if (resolved.videoList.length > 0) {
          videoList = [...(videoList ?? []), ...resolved.videoList];
        }
        if (resolved.audioList.length > 0) {
          audioList = [...(audioList ?? []), ...resolved.audioList];
        }
        if (resolved.fileList.length > 0) {
          fileList = [...(fileList ?? []), ...resolved.fileList];
        }
      }
    } catch (err) {
      // Never persist unverified cross-account file references on a creator-owned message.
      if (attachmentOwner) throw err;
      // Non-fatal: a resolver hiccup (S3 / DB blip) must not block the run —
      // the text prompt still works. Persist the file→message relation anyway
      // so the attachment isn't lost; only its preview / parsed content is.
      log('execAgent: attachment resolution failed, continuing without previews: %O', err);
      fileIds = Array.from(new Set([...(fileIds ?? []), ...attachedFileIds]));
    }
  }

  // Normalize an empty (all-failed) upload to undefined so callers don't attach
  // an empty messagesFiles relation.
  if (fileIds && fileIds.length === 0) fileIds = undefined;

  return { audioList, fileIds, fileList, imageList, videoList, warnings };
};
