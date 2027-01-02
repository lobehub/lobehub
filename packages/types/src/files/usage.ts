/** What kind of file occupies the storage, from its MIME type. */
export const FILE_USAGE_CATEGORIES = ['image', 'video', 'audio', 'document', 'other'] as const;
export type FileUsageCategory = (typeof FILE_USAGE_CATEGORIES)[number];

/**
 * What put a file in storage. Coarser than `FileSource` where the reader would
 * not tell the values apart (generated media), finer where rows carry no source
 * at all and only their storage path says what wrote them.
 */
export const FILE_USAGE_ORIGINS = [
  'upload',
  'tool',
  'sandbox',
  'browser',
  'mcp',
  'generation',
  'acceptance',
  'artboard',
  'canvas',
  'page',
  'agentDocument',
  'work',
  'skill',
  'meeting',
  'shareVisitor',
] as const;
export type FileUsageOrigin = (typeof FILE_USAGE_ORIGINS)[number];

export interface FileUsageSlice<TKey extends string = string> {
  bytes: number;
  files: number;
  key: TKey;
}

/** Everything a storage quota counts, split three ways; each split sums to the total. */
export interface FileUsageSummary {
  byCategory: FileUsageSlice<FileUsageCategory>[];
  byOrigin: FileUsageSlice<FileUsageOrigin>[];
  bytes: number;
  /** Keyed by user id. */
  byUploader: FileUsageSlice[];
  files: number;
}

export interface FileUsageItem {
  category: FileUsageCategory;
  createdAt: Date;
  fileType: string;
  /**
   * `null` together with `name` when the viewer may not see the file: it is
   * still counted, but its id alone would be enough to open it.
   */
  id: string | null;
  /** In the recycle bin: occupies storage until it is purged. */
  inTrash: boolean;
  /** Names the row for a cleanup without giving the file away; never opens it. */
  key: string;
  name: string | null;
  /** Whether the viewer can open and download it: any file of their own, others' only from the library. */
  openable: boolean;
  origin: FileUsageOrigin;
  size: number;
  userId: string;
}

export interface FileUsageFilterParams {
  categories?: FileUsageCategory[];
  origins?: FileUsageOrigin[];
  userIds?: string[];
}

export interface FileUsageListParams extends FileUsageFilterParams {
  limit: number;
  offset: number;
}

/** The files a workspace cleanup covers: picked rows, or everything the filters match. */
export type FileUsageCleanupTarget =
  | { keys: string[] }
  | {
      /** Files added after the cleanup was confirmed are kept. */
      createdBefore: Date;
      filters: FileUsageFilterParams;
    };

/** What a cleanup would delete, told before it is confirmed. */
export interface FileUsageCleanupPreview {
  bytes: number;
  files: number;
  /** Files the viewer may not see, `privateFiles` included. */
  hiddenFiles: number;
  /** Other members' private files. */
  privateFiles: number;
}
