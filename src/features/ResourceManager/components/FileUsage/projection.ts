import type { FileUsageList } from '@/database/repositories/fileUsage';
import { defineReplica } from '@/libs/replica';

export interface FileUsageParams {
  fileId: string;
}

/**
 * Where one file is used, keyed by the file. Persisted so reopening a file's
 * panel paints its places at once while the server answers; IndexedDB keeps the
 * `referencedAt` dates as dates. The cache scope (user + workspace) keeps one
 * workspace's places from showing in another.
 */
export const fileUsageResource = defineReplica<FileUsageParams, FileUsageList>({
  key: ({ fileId }) => fileId,
  name: 'fileUsages',
  persist: { maxEntries: 100 },
  storage: 'indexedDB',
  version: 1,
});
