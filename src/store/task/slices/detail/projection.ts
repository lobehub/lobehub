import type { TaskDetailData } from '@lobechat/types';

import { defineReplica } from '@/libs/replica';

/** Canonical task ids only. Display aliases live in `taskRefIdResource`. */
export const taskDetailResource = defineReplica<string, TaskDetailData>({
  key: (id) => id,
  name: 'taskDetail',
  storage: 'indexedDB',
  version: 2,
});

/** Least recently used `identifier → id` rows past this are evicted. */
const MAX_PERSISTED_TASK_REFS = 1000;

/**
 * `identifier → task id` (`T-12 → task_…`), keyed by the identifier. Task
 * routes carry the identifier while the detail replica is keyed by id, so
 * without this row a reload could not find the persisted detail and had to
 * wait for the server to resolve the identifier first. Written by every read
 * that returns `{ id, identifier }` (lists, boards, details and their
 * subtasks); the detail fetch still confirms the task behind it.
 */
export const taskRefIdResource = defineReplica<string, string>({
  key: (ref) => ref,
  name: 'taskRefId',
  persist: { maxEntries: MAX_PERSISTED_TASK_REFS },
  storage: 'indexedDB',
  version: 1,
});
