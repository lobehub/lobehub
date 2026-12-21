import { useClientDataSWR } from '@/libs/swr';
import { fileService } from '@/services/file';

export const ORPHANED_FILES_SWR_KEY = 'drive.orphanedFiles';

export type OrphanedFilesResult = Awaited<ReturnType<typeof fileService.listOrphanedFiles>>;
export type OrphanedFile = OrphanedFilesResult['items'][number];
export type OrphanedFileCategory = OrphanedFile['category'];

/**
 * The caller's unlinked files in the active scope. The drive's tabs read it to
 * decide whether the "Unlinked" tab appears at all, so it is cached across the
 * drive and not refetched on every focus.
 */
export const useOrphanedFiles = () =>
  useClientDataSWR<OrphanedFilesResult>(
    ORPHANED_FILES_SWR_KEY,
    () => fileService.listOrphanedFiles(),
    { revalidateOnFocus: false },
  );
