import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import type { FileUsageList } from '@/database/repositories/fileUsage';
import {
  createReplicaSlice,
  createReplicaState,
  recordLens,
  type ReplicaState,
  type ReplicaSyncResult,
} from '@/libs/replica';
import { fileService } from '@/services/file';
import { createDevtools } from '@/store/middleware/createDevtools';

import { fileUsageResource } from './projection';

export interface FileUsageStoreState {
  /** File id → the places that use it. */
  usageMap: Record<string, FileUsageList>;
  usageReplica: ReplicaState<FileUsageList>;
}

const initialFileUsageState: FileUsageStoreState = {
  usageMap: {},
  usageReplica: createReplicaState(),
};

export const useFileUsageStore = createWithEqualityFn<FileUsageStoreState>()(
  createDevtools('fileUsage')(() => initialFileUsageState),
  shallow,
);

const fileUsageReplica = createReplicaSlice(fileUsageResource, {
  actionPrefix: 'fileUsage',
  fetcher: ({ fileId }) => fileService.getFileUsages(fileId),
  get: useFileUsageStore.getState,
  set: useFileUsageStore.setState,
  stateKey: 'usageReplica',
  view: recordLens<FileUsageStoreState, FileUsageList>('usageMap'),
});

/** Syncs where `fileId` is used; read the result with {@link fileUsageSelectors.usages}. */
export const useFetchFileUsages = (fileId: string): ReplicaSyncResult =>
  fileUsageReplica.useSync({ fileId });

export const fileUsageSelectors = {
  usages: (fileId: string) => (state: FileUsageStoreState) => state.usageMap[fileId],
};
