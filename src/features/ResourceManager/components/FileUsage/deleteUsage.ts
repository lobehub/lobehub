import type { FileUsageList } from '@/database/repositories/fileUsage';
import { fileService } from '@/services/file';

export interface DeleteUsageSummary {
  /** Places using at least one of the files. */
  places: number;
  /** Files among those asked about that some place still uses. */
  usedFiles: number;
}

/**
 * What deleting these files breaks, or `undefined` when that cannot be told
 * right now. A failed lookup must not block a delete the person already asked
 * for, so callers fall back to the plain confirmation.
 */
export const summarizeDeleteUsage = async (
  fileIds: string[],
): Promise<DeleteUsageSummary | undefined> => {
  if (fileIds.length === 0) return { places: 0, usedFiles: 0 };
  try {
    const counts = Object.values(await fileService.countFileUsages(fileIds));
    return {
      places: counts.reduce((total, count) => total + count, 0),
      usedFiles: counts.filter((count) => count > 0).length,
    };
  } catch (error) {
    console.error('Failed to read file usages before delete:', error);
    return undefined;
  }
};

/** The places one file is used in, or `undefined` when the lookup fails; see {@link summarizeDeleteUsage}. */
export const loadDeleteUsages = async (fileId: string): Promise<FileUsageList | undefined> => {
  try {
    return await fileService.getFileUsages(fileId);
  } catch (error) {
    console.error('Failed to read file usages before delete:', error);
    return undefined;
  }
};
