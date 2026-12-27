import type { LobeChatDatabase } from '@/database/type';

interface WorkFilesContext {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/** Runs after a file was shared with the workspace or made private. */
export const onFileVisibilityChanged = async (
  _ctx: WorkFilesContext,
  _params: { fileId: string; visibility: 'private' | 'public' },
): Promise<void> => {};

/**
 * Runs before a Work is deleted. A returned cleanup runs once the Work is gone,
 * for files (`FileSource.WorkVersion`) nothing else refers to.
 */
export const prepareWorkDeletion = async (
  _ctx: WorkFilesContext,
  _workId: string,
): Promise<(() => Promise<void>) | undefined> => undefined;
