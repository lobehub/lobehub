import type { ObjectVersion, PreSignedUpload, ReadObjectOptions } from '@/server/modules/S3';

export type { PreSignedUpload };

/**
 * File service implementation interface
 */
export interface FileServiceImpl {
  /**
   * Create cached pre-signed preview URL
   */
  createCachedPreSignedUrlForPreview: (url?: string | null, expiresIn?: number) => Promise<string>;

  /**
   * Resolve a stored file URL to a pre-signed browser download URL.
   */
  createDownloadUrl: (url: string, fileName: string, expiresIn?: number) => Promise<string>;

  /**
   * Create pre-signed upload descriptor
   */
  createPreSignedUpload: (key: string, options?: { private?: boolean }) => Promise<PreSignedUpload>;

  /**
   * Create pre-signed upload URL
   */
  createPreSignedUrl: (key: string) => Promise<string>;

  /**
   * Create a pre-signed URL that asks the browser to download the file.
   */
  createPreSignedUrlForDownload: (
    key: string,
    fileName: string,
    expiresIn?: number,
  ) => Promise<string>;

  /**
   * Create pre-signed preview URL
   */
  createPreSignedUrlForPreview: (key: string, expiresIn?: number) => Promise<string>;

  /**
   * Delete file
   */
  deleteFile: (key: string, version?: ObjectVersion) => Promise<any>;

  /**
   * Delete files in batch
   */
  deleteFiles: (keys: string[]) => Promise<any>;

  /**
   * Get file byte array. `options.maxBytes` refuses larger files before reading them.
   */
  getFileByteArray: (key: string, options?: ReadObjectOptions) => Promise<Uint8Array>;

  /**
   * Get file content
   */
  getFileContent: (
    key: string,
    byteLength?: number,
    options?: ReadObjectOptions,
  ) => Promise<string>;

  /**
   * Get file metadata from storage
   * Used to verify actual file size instead of trusting client-provided values
   */
  getFileMetadata: (key: string) => Promise<{ contentLength: number; contentType?: string }>;

  /**
   * Stream file content with cancellation.
   */
  getFileStream: (key: string, signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>;

  /**
   * Get full file URL
   */
  getFullFileUrl: (url?: string | null, expiresIn?: number) => Promise<string>;

  /**
   * Extract key from full URL
   */
  getKeyFromFullUrl: (url: string) => Promise<string | null>;

  /**
   * Up to `limit` storage keys under a prefix, in lexical order
   */
  listFileKeys: (prefix: string, limit?: number) => Promise<string[]>;

  /**
   * Like listFileKeys, with each object's ETag (unquoted) and size
   */
  listFileObjects: (
    prefix: string,
    limit?: number,
  ) => Promise<{ etag: string; key: string; size: number }[]>;

  /**
   * Upload buffer with specified content type (for any file type)
   */
  uploadBuffer: (
    key: string,
    buffer: Buffer,
    contentType: string,
    options?: { abortSignal?: AbortSignal; private?: boolean },
  ) => Promise<{ key: string }>;

  /**
   * Upload content
   */
  uploadContent: (path: string, content: string) => Promise<any>;

  /**
   * Upload media file (images only)
   */
  uploadMedia: (key: string, buffer: Buffer) => Promise<{ key: string }>;

  /**
   * Upload content produced piece by piece without holding all of it in memory
   */
  uploadStream: (
    key: string,
    chunks: AsyncIterable<string | Uint8Array>,
    contentType: string,
    options?: { abortSignal?: AbortSignal; private?: boolean },
  ) => Promise<ObjectVersion & { key: string; size: number }>;
}
