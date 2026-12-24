import { LOBE_CHAT_CLOUD } from '@lobechat/business-const';
import {
  isTransportStreamHeader,
  TRANSPORT_STREAM_HEADER_SIZE,
} from '@lobechat/utils/transportStream';
import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import { handleFileUploadError } from '@/business/client/handleFileUploadError';
import { fileService } from '@/services/file';
import { hashFile } from '@/services/hashFile';
import { type SignedUpload, uploadService } from '@/services/upload';
import type { StoreSetter } from '@/store/types';
import type { FileUploadRef, UploadFileItem } from '@/types/files';
import { getAudioDuration } from '@/utils/client/audioDuration';
import { getImageDimensions } from '@/utils/client/imageDimensions';
import { getImageThumbhash } from '@/utils/client/imageThumbhash';

import type { FileStore } from '../../store';
import { audioMimeFromExtension } from '../chat/uploadGuard';

type OnStatusUpdate = (
  data:
    | {
        id: string;
        type: 'updateFile';
        value: Partial<UploadFileItem>;
      }
    | {
        id: string;
        type: 'removeFile';
      },
) => void;

interface UploadWithProgressParams {
  abortController?: AbortController;
  /**
   * Agent whose conversation this upload is attached to. In a public agent the
   * server shares the attachment with the conversation's readers.
   */
  conversationAgentId?: string;
  file: File;
  /**
   * Additional metadata persisted with the file record. Media capture flows use
   * this for duration/codec while the storage path metadata continues to come
   * from the upload service.
   */
  fileMetadata?: Record<string, unknown>;
  knowledgeBaseId?: string;
  onStatusUpdate?: OnStatusUpdate;
  parentId?: string;
  /**
   * What the upload belongs to: `library` for material put in the Drive, else the
   * surface it is attached to. Omitted, the server takes it from `source`, else
   * library material.
   */
  ref?: FileUploadRef;
  /**
   * Optional flag to indicate whether to skip the file type check.
   * When set to `true`, any file type checks will be bypassed.
   * Default is `false`, which means file type checks will be performed.
   */
  skipCheckFileType?: boolean;
  /**
   * Optional source identifier for the file (e.g., 'page-editor', 'image_generation')
   */
  source?: string;
  uploadId?: string;
  /**
   * Optional workspace visibility override sent to `file.createFile`. Only
   * meaningful in workspace mode; personal mode ignores it server-side. When
   * omitted the server picks its default (top-level uploads default to
   * `'private'`, children inherit their parent document's visibility).
   */
  visibility?: 'private' | 'public';
  /**
   * Pins the scope every step of the upload runs in, `null` being the personal one. `undefined`
   * follows the active workspace; a surface owned by a known scope (a Channel) passes its own.
   */
  workspaceId?: string | null;
}

interface UploadWithProgressResult {
  dimensions?: {
    height: number;
    ratio: number;
    width: number;
  };
  filename?: string;
  id: string;
  url: string;
}

export const normalizeUploadedFileType = async (
  file: File,
): Promise<{ detectedMimeType?: string; file: File }> => {
  const { fileTypeFromBlob } = await import('file-type');
  const detectedMimeType = (await fileTypeFromBlob(file))?.mime;

  if (/\.ts$/i.test(file.name) && (!file.type || file.type === 'application/octet-stream')) {
    const header = new Uint8Array(await file.slice(0, TRANSPORT_STREAM_HEADER_SIZE).arrayBuffer());
    if (isTransportStreamHeader(header))
      return {
        detectedMimeType: 'video/mp2t',
        file: new File([file], file.name, { lastModified: file.lastModified, type: 'video/mp2t' }),
      };
  }

  if (!detectedMimeType?.startsWith('image/') || detectedMimeType === file.type) {
    return { detectedMimeType, file };
  }

  return {
    detectedMimeType,
    file: new File([file], file.name, {
      lastModified: file.lastModified,
      type: detectedMimeType,
    }),
  };
};

type ExistingFileMetadata = Record<string, unknown> & { path?: string };

const normalizeExistingFileMetadata = (metadata: unknown): ExistingFileMetadata => {
  // Existing hash records can come from generated assets or older upload paths where metadata is null.
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};

  return metadata as ExistingFileMetadata;
};

type Setter = StoreSetter<FileStore>;

export const createFileUploadSlice = (set: Setter, get: () => FileStore, _api?: unknown) =>
  new FileUploadActionImpl(set, get, _api);

export class FileUploadActionImpl {
  constructor(set: Setter, get: () => FileStore, _api?: unknown) {
    void _api;
    void set;
    void get;
  }

  uploadBase64FileWithProgress = async (
    base64: string,
    ref: FileUploadRef,
  ): Promise<UploadWithProgressResult | undefined> => {
    let uploadedPathname: string | undefined;
    try {
      // Extract image dimensions and the blurred placeholder from base64 data
      const [dimensions, thumbhash] = await Promise.all([
        getImageDimensions(base64),
        getImageThumbhash(base64),
      ]);

      const { metadata, fileType, size, hash } = await uploadService.uploadBase64ToS3(base64);
      uploadedPathname = metadata.path;

      const res = await fileService.createFile({
        fileType,
        hash,
        metadata: { ...metadata, ...dimensions, ...(thumbhash && { thumbhash }) },
        name: metadata.filename,
        ref,
        size,
        url: metadata.path,
      });
      uploadedPathname = undefined;
      return { ...res, dimensions, filename: metadata.filename };
    } catch (error) {
      if (uploadedPathname) await uploadService.releaseUpload(uploadedPathname);
      if (handleFileUploadError(error)) return;

      throw error;
    }
  };

  uploadWithProgress = async ({
    file,
    onStatusUpdate,
    knowledgeBaseId,
    skipCheckFileType,
    parentId,
    source,
    uploadId,
    abortController,
    visibility,
    fileMetadata,
    conversationAgentId,
    ref,
    workspaceId,
  }: UploadWithProgressParams): Promise<UploadWithProgressResult | undefined> => {
    const statusId = uploadId ?? file.name;
    let uploadedPathname: string | undefined;
    /** Signed ahead and not yet handed to the upload, which then owns its cleanup. */
    let signed: SignedUpload | undefined;

    try {
      const { detectedMimeType, file: normalizedFile } = await normalizeUploadedFileType(file);
      const extensionAudioMime = audioMimeFromExtension(normalizedFile.name);
      const audioDurationPromise =
        normalizedFile.type.startsWith('audio/') || extensionAudioMime
          ? getAudioDuration(normalizedFile).catch(() => undefined)
          : undefined;

      // Each step below is a round trip or a decode; none needs another's result, so they
      // overlap instead of queueing. Signing is speculative and released if the file exists.
      signed = uploadService.signUpload(normalizedFile, workspaceId);

      // 1. extract image dimensions and the blurred placeholder if applicable
      const imageMetadata = Promise.all([
        getImageDimensions(normalizedFile),
        getImageThumbhash(normalizedFile),
      ]);

      // 2. check file hash
      const hash = await hashFile(normalizedFile, abortController?.signal, (progress) => {
        onStatusUpdate?.({
          id: statusId,
          type: 'updateFile',
          value: { status: 'pending', uploadState: { progress, restTime: 0, speed: 0 } },
        });
      });

      const [checkStatus, [dimensions, thumbhash]] = await Promise.all([
        fileService.checkFileHash(hash, workspaceId),
        imageMetadata,
      ]);
      let metadata: ExistingFileMetadata;

      // 3. if file exist, just skip upload
      if (checkStatus.isExist) {
        if (signed) void uploadService.releaseSignedUpload(signed);
        signed = undefined;
        metadata = normalizeExistingFileMetadata(checkStatus.metadata);
        onStatusUpdate?.({
          id: statusId,
          type: 'updateFile',
          value: { status: 'processing', uploadState: { progress: 100, restTime: 0, speed: 0 } },
        });
      }
      // 3. if file don't exist, need upload files
      else {
        const handedOver = signed;
        signed = undefined;
        const { data, success } = await uploadService.uploadFileToS3(normalizedFile, {
          abortController,
          signed: handedOver,
          onNotSupported: () => {
            onStatusUpdate?.({ id: statusId, type: 'removeFile' });
            toast.info({
              description: t('upload.fileOnlySupportInServerMode', {
                cloud: LOBE_CHAT_CLOUD,
                ext: normalizedFile.name.split('.').pop(),
                ns: 'error',
              }),
              duration: 5000,
            });
          },
          onProgress: (status, upload) => {
            onStatusUpdate?.({
              id: statusId,
              type: 'updateFile',
              value: { status: status === 'success' ? 'processing' : status, uploadState: upload },
            });
          },
          skipCheckFileType,
          workspaceId,
        });
        if (!success) return;

        metadata = { ...data };
        uploadedPathname = data.path;
      }

      // 4. use more powerful file type detector to get file type
      let fileType = normalizedFile.type || detectedMimeType || 'text/plain';

      // Audio containers like .m4a share the ISO-BMFF box with .mp4, so both the browser and
      // byte-sniffing may report an empty or `video/*` mime. Trust the extension to keep these
      // classified (and rendered) as audio.
      if (extensionAudioMime && !fileType.startsWith('audio/')) fileType = extensionAudioMime;

      const durationMs = fileType.startsWith('audio/')
        ? await (audioDurationPromise ?? getAudioDuration(normalizedFile).catch(() => undefined))
        : undefined;

      // 5. create file to db
      // Fall back to the global file URL when legacy/generated metadata has no `path`.
      const fileUrl = metadata.path || checkStatus.url;
      if (!fileUrl) throw new Error('File upload failed: missing file url');

      const data = await fileService.createFile(
        {
          conversationAgentId,
          fileType,
          hash,
          metadata: {
            ...fileMetadata,
            ...metadata,
            ...dimensions,
            ...(thumbhash && { thumbhash }),
            ...(durationMs === undefined ? {} : { durationMs }),
          },
          name: normalizedFile.name,
          ref,
          parentId,
          size: normalizedFile.size,
          source,
          url: fileUrl,
          visibility,
        },
        knowledgeBaseId,
        workspaceId,
      );
      uploadedPathname = undefined;

      onStatusUpdate?.({
        id: statusId,
        type: 'updateFile',
        value: {
          ...(dimensions && { dimensions }),
          fileType,
          fileUrl: data.url,
          id: data.id,
          status: 'success',
          uploadState: { progress: 100, restTime: 0, speed: 0 },
        },
      });

      return { ...data, dimensions, filename: normalizedFile.name };
    } catch (error) {
      if (signed) void uploadService.releaseSignedUpload(signed);
      if (uploadedPathname) await uploadService.releaseUpload(uploadedPathname, workspaceId);
      if (abortController?.signal.aborted) {
        onStatusUpdate?.({
          id: statusId,
          type: 'updateFile',
          value: { status: 'cancelled', uploadState: { progress: 0, restTime: 0, speed: 0 } },
        });
        return;
      }

      if (
        handleFileUploadError(error, {
          onUploadBlocked: ({ code, description }) =>
            onStatusUpdate?.({
              id: statusId,
              type: 'updateFile',
              value: { error: description, errorCode: code, status: 'error' },
            }),
        })
      ) {
        return;
      }

      throw error;
    }
  };
}

export type FileUploadAction = Pick<FileUploadActionImpl, keyof FileUploadActionImpl>;
