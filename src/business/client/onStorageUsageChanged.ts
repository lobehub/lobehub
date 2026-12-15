/**
 * Notifies optional deployment hooks that persisted file or vector storage
 * usage may have changed (for example after deleting files, documents, or
 * knowledge bases, or purging the recycle bin) so quota displays can
 * revalidate promptly.
 */
export const notifyStorageUsageChanged = (): void => {};
