import { useClientDataSWR } from '@/libs/swr';
import { fileService } from '@/services/file';

export const ORPHANED_FILES_SWR_KEY = 'drive.orphanedFiles';

export type OrphanedFilesResult = Awaited<ReturnType<typeof fileService.listOrphanedFiles>>;
export type OrphanedFile = OrphanedFilesResult['items'][number];
export type OrphanedFileCategory = OrphanedFile['category'];

/**
 * The caller's unlinked files in the active scope. The drive's tabs read it to
 * decide whether the "Unlinked" tab appears at all, so one answer serves the
 * whole session: the scan can take minutes on a busy account, and refetching or
 * retrying it on every visit would run several side by side. Deleting files
 * mutates it.
 */
export const useOrphanedFiles = () =>
  useClientDataSWR<OrphanedFilesResult>(
    ORPHANED_FILES_SWR_KEY,
    () => fileService.listOrphanedFiles(),
    {
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
    },
  );
