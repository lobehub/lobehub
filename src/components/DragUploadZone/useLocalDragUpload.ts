import debug from 'debug';
import { useCallback } from 'react';

import { isSupportedChatImageFile } from '@/store/file/slices/chat/uploadGuard';
import { getElectronLocalFilePath } from '@/utils/electron/localFilePath';

const log = debug('lobe-client:drag-upload:local');

/**
 * Maximum size for a dropped raster image to bypass `<localFile>` path
 * referencing and upload directly as a vision attachment (so vision models and
 * Brain-Hand runs see the image on Turn 1 without a remote-read round-trip).
 * Larger images stay as local path references to avoid slow uploads.
 */
export const MAX_DIRECT_VISION_IMAGE_BYTES = 10 * 1024 * 1024;

export interface PartitionDroppedItemsOptions {
  maxDirectImageBytes?: number;
  /**
   * Keep supported raster images (`<= maxDirectImageBytes`) in the upload
   * `files` bucket so vision models and Brain-Hand runs receive them directly
   * on Turn 1 with an inline thumbnail preview.
   */
  uploadImagesDirectly?: boolean;
}

export type DragContentKind = 'files' | 'folders' | 'mixed' | 'none';

export type FolderUnsupportedReason = 'default' | 'remote-target';

export interface DroppedLocalPath {
  isDirectory: boolean;
  name: string;
  path: string;
}

export interface PartitionedDroppedLocalPaths {
  files: File[];
  localPaths: DroppedLocalPath[];
}

export interface ExtractDroppedFilesOptions {
  /**
   * Recursively flatten dropped directories into individual files for upload.
   * Keep `false` (default) on chat surfaces so dragging a local folder onto a
   * remote-device or cloud conversation never silently uploads an entire
   * directory tree or passes a directory inode `File` into file upload.
   */
  allowFolderUpload?: boolean;
}

export interface ExtractedDroppedFiles {
  files: File[];
  skippedDirectories: string[];
}

export interface SkippedDirectoriesEvent {
  directories: string[];
  hasFiles: boolean;
}

const safeGetEntry = (item: DataTransferItem): FileSystemEntry | null => {
  try {
    return item.webkitGetAsEntry();
  } catch {
    return null;
  }
};

const readAllDirectoryEntries = (
  dirReader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> =>
  new Promise((resolve) => {
    const allEntries: FileSystemEntry[] = [];
    const readBatch = () => {
      dirReader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(allEntries);
            return;
          }
          allEntries.push(...batch);
          readBatch();
        },
        () => resolve(allEntries),
      );
    };
    readBatch();
  });

/**
 * Process a FileSystemEntry recursively to extract all files
 */
const processEntry = async (entry: FileSystemEntry): Promise<File[]> => {
  if (entry.isFile) {
    return new Promise((resolve) => {
      (entry as FileSystemFileEntry).file(
        (file) => resolve([file]),
        () => resolve([]),
      );
    });
  }

  if (entry.isDirectory) {
    const entries = await readAllDirectoryEntries(
      (entry as FileSystemDirectoryEntry).createReader(),
    );
    const fileArrays = await Promise.all(entries.map((element) => processEntry(element)));
    return fileArrays.flat();
  }

  return [];
};

interface CapturedDroppedItem {
  entry: FileSystemEntry | null;
  file: File | null;
}

/**
 * Capture every `DataTransferItem`'s `webkitGetAsEntry()` and `getAsFile()`
 * synchronously during the drop turn before any `await`. Browsers lock the
 * drag data store once the synchronous event handler yields, causing later
 * reads to return `null`.
 */
const captureDroppedFileItems = (items: DataTransferItem[]): CapturedDroppedItem[] => {
  const captured: CapturedDroppedItem[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    captured.push({
      entry: safeGetEntry(item),
      file: item.getAsFile(),
    });
  }
  return captured;
};

/**
 * Extract files from DataTransferItems, distinguishing directories before
 * calling `item.getAsFile()`.
 *
 * On Chromium/Electron (macOS), dragging a directory produces a non-null `File`
 * from `getAsFile()` whose size is the directory inode size (e.g. 2.1 KB) and
 * whose content cannot be read (`NotReadableError` / `EISDIR`). Checking
 * `webkitGetAsEntry()` first ensures directories are either recursively
 * flattened (when `allowFolderUpload` is enabled, e.g. Drive / Library) or
 * skipped cleanly (on chat composers when local path reference is off).
 */
export const extractFilesFromDataTransferItems = async (
  items: DataTransferItem[],
  options?: ExtractDroppedFilesOptions,
): Promise<ExtractedDroppedFiles> => {
  const allowFolderUpload = !!options?.allowFolderUpload;
  const captured = captureDroppedFileItems(items);
  const skippedDirectories: string[] = [];
  const filePromises: Promise<File[]>[] = [];

  for (const { entry, file } of captured) {
    if (entry?.isDirectory) {
      if (allowFolderUpload) {
        filePromises.push(processEntry(entry));
      } else {
        skippedDirectories.push(entry.name || file?.name || '');
      }
      continue;
    }

    // Safari browser may throw error when using FileSystemFileEntry.file()
    // So we prioritize using getAsFile() for regular files for better browser compatibility
    if (file) {
      filePromises.push(Promise.resolve([file]));
    } else if (entry) {
      filePromises.push(processEntry(entry));
    }
  }

  const fileArrays = await Promise.all(filePromises);
  return { files: fileArrays.flat(), skippedDirectories };
};

/**
 * Extract files from DataTransferItems, skipping directories unless
 * `allowFolderUpload` is explicitly enabled.
 */
export const getFileListFromDataTransferItems = async (
  items: DataTransferItem[],
  options?: ExtractDroppedFilesOptions,
): Promise<File[]> => {
  const { files } = await extractFilesFromDataTransferItems(items, options);
  return files;
};

/**
 * Inspect DataTransferItems synchronously (callable in dragenter / dragover)
 * to classify dragged content into 'files', 'folders', 'mixed', or 'none'.
 *
 * Browsers expose item.webkitGetAsEntry() during drag events with metadata
 * (isFile / isDirectory) accessible, even though content reads are gated to drop.
 */
export const detectDragContentKind = (items: DataTransferItemList | null): DragContentKind => {
  if (!items || items.length === 0) return 'none';

  let hasFolder = false;
  let hasFile = false;

  for (const item of Array.from(items)) {
    if (item.kind !== 'file') continue;
    const entry = safeGetEntry(item);
    if (entry?.isDirectory) {
      hasFolder = true;
    } else {
      hasFile = true;
    }
    if (hasFolder && hasFile) break;
  }

  if (hasFolder && hasFile) return 'mixed';
  if (hasFolder) return 'folders';
  if (hasFile) return 'files';
  return 'none';
};

/**
 * Partition dropped DataTransferItems into top-level local path references (with
 * absolute filesystem paths via Electron's webUtils) and upload fallback files.
 * Folders are NOT recursed into when their path resolves — the caller is
 * expected to reference the folder itself.
 *
 * When a path cannot be resolved (e.g. running in browser), the item falls back
 * to upload. Directories are flattened so the user does not silently lose data.
 */
export const partitionDroppedItemsAsLocalPaths = async (
  items: DataTransferItem[],
  options?: PartitionDroppedItemsOptions,
): Promise<PartitionedDroppedLocalPaths> => {
  const captured = captureDroppedFileItems(items);
  const filePromises: Promise<File[]>[] = [];
  const localPaths: DroppedLocalPath[] = [];
  const uploadImagesDirectly = !!options?.uploadImagesDirectly;
  const maxDirectImageBytes = options?.maxDirectImageBytes ?? MAX_DIRECT_VISION_IMAGE_BYTES;

  for (const { entry, file: topLevelFile } of captured) {
    const isDirectory = !!entry?.isDirectory;

    if (
      uploadImagesDirectly &&
      !isDirectory &&
      topLevelFile &&
      isSupportedChatImageFile(topLevelFile) &&
      topLevelFile.size <= maxDirectImageBytes
    ) {
      filePromises.push(Promise.resolve([topLevelFile]));
      continue;
    }

    const path = topLevelFile ? getElectronLocalFilePath(topLevelFile) : null;

    if (path) {
      localPaths.push({
        isDirectory,
        name: topLevelFile?.name || entry?.name || path.split('/').pop() || path,
        path,
      });
      continue;
    }

    if (entry?.isDirectory) {
      filePromises.push(processEntry(entry));
      continue;
    }

    if (topLevelFile) {
      filePromises.push(Promise.resolve([topLevelFile]));
    } else if (entry) {
      filePromises.push(processEntry(entry));
    }
  }

  const fileArrays = await Promise.all(filePromises);
  return { files: fileArrays.flat(), localPaths };
};

export interface UseLocalDragUploadOptions {
  /**
   * When true (and local path reference is off), dropped directories are
   * recursively flattened into individual files for upload (e.g. Resource
   * Manager). Defaults to `false` so chat composers skip directories cleanly
   * instead of uploading an entire folder tree or failing on a directory inode.
   */
  allowFolderUpload?: boolean;
  /**
   * Whether the drag upload is disabled
   */
  disabled?: boolean;
  /**
   * When true, top-level files and folders are routed to onLocalPaths instead of
   * being uploaded. Requires Electron (uses webUtils.getPathForFile) to resolve
   * absolute filesystem paths.
   */
  enableLocalPathReference?: boolean;
  /**
   * Called when dropped directories were skipped because neither local path
   * reference nor folder upload is enabled.
   */
  onDirectoriesSkipped?: (event: SkippedDirectoriesEvent) => void;
  /**
   * Callback for top-level dropped files and folders when local path reference
   * mode is on.
   */
  onLocalPaths?: (paths: DroppedLocalPath[]) => void | Promise<void>;
  /**
   * Callback when files are dropped
   */
  onUploadFiles: (files: File[]) => void | Promise<void>;
  /**
   * When true (together with `enableLocalPathReference`), supported raster
   * images up to `MAX_DIRECT_VISION_IMAGE_BYTES` are routed to `onUploadFiles`
   * instead of `onLocalPaths` so vision models and Brain-Hand runs see them on
   * Turn 1.
   */
  uploadImagesDirectly?: boolean;
}

export interface UseLocalDragUploadResult {
  /**
   * Props to spread on the container element
   */
  getContainerProps: () => {
    onDragOver: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
  };
}

/**
 * Hook for handling local (container-scoped) drag and drop file uploads.
 *
 * This hook only handles dragOver (to allow drop) and drop events.
 * The global drag state is managed by DragUploadProvider.
 *
 * IMPORTANT: We intentionally do NOT call stopPropagation() to allow
 * events to bubble up to the window where DragUploadProvider listens.
 */
export const useLocalDragUpload = (
  options: UseLocalDragUploadOptions,
): UseLocalDragUploadResult => {
  const {
    allowFolderUpload = false,
    onUploadFiles,
    disabled = false,
    enableLocalPathReference,
    onDirectoriesSkipped,
    onLocalPaths,
    uploadImagesDirectly,
  } = options;

  // Only preventDefault to allow drop, do NOT stopPropagation
  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (disabled) return;
      if (!e.dataTransfer?.types.includes('Files')) return;

      e.preventDefault();
      // Do NOT call stopPropagation - let event bubble to Provider
    },
    [disabled],
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      if (disabled) return;
      if (!e.dataTransfer?.items || e.dataTransfer.items.length === 0) return;

      const isFile = e.dataTransfer.types.includes('Files');
      if (!isFile) return;

      e.preventDefault();
      // Do NOT call stopPropagation - let event bubble to Provider

      const items = Array.from(e.dataTransfer.items);

      if (enableLocalPathReference && onLocalPaths) {
        const { localPaths, files } = await partitionDroppedItemsAsLocalPaths(items, {
          uploadImagesDirectly,
        });
        log(
          'drop partitioned: %d local path(s), %d upload fallback file(s)',
          localPaths.length,
          files.length,
        );
        if (localPaths.length > 0) {
          await onLocalPaths(localPaths);
        }
        if (files.length > 0) {
          await onUploadFiles(files);
        }
        return;
      }

      log('drop without local-path reference, extracting upload files');
      const { files, skippedDirectories } = await extractFilesFromDataTransferItems(items, {
        allowFolderUpload,
      });
      if (skippedDirectories.length > 0) {
        onDirectoriesSkipped?.({
          directories: skippedDirectories,
          hasFiles: files.length > 0,
        });
      }
      if (files.length === 0) return;
      await onUploadFiles(files);
    },
    [
      allowFolderUpload,
      disabled,
      enableLocalPathReference,
      onDirectoriesSkipped,
      onLocalPaths,
      onUploadFiles,
      uploadImagesDirectly,
    ],
  );

  const getContainerProps = useCallback(
    () => ({
      onDragOver: handleDragOver,
      onDrop: handleDrop,
    }),
    [handleDragOver, handleDrop],
  );

  return {
    getContainerProps,
  };
};
