import type { ChatTopicMetadata, UIChatMessage } from '@lobechat/types';

export const getHeteroWorkingDirectoryKey = (workingDirectory: string | undefined): string =>
  workingDirectory ?? '';

export const getHeteroSessionIdForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
): string | undefined => {
  const key = getHeteroWorkingDirectoryKey(workingDirectory);
  return metadata?.heteroSessionIdByWorkingDirectory?.[key];
};

export const getHeteroSessionBindingKeyForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
): string | undefined => {
  const key = getHeteroWorkingDirectoryKey(workingDirectory);
  return metadata?.heteroSessionBindingKeyByWorkingDirectory?.[key];
};

export const setHeteroSessionIdForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
  sessionId: string,
): Record<string, string> => ({
  ...metadata?.heteroSessionIdByWorkingDirectory,
  [getHeteroWorkingDirectoryKey(workingDirectory)]: sessionId,
});

export const setHeteroSessionBindingKeyForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
  bindingKey: string,
): Record<string, string> => ({
  ...metadata?.heteroSessionBindingKeyByWorkingDirectory,
  [getHeteroWorkingDirectoryKey(workingDirectory)]: bindingKey,
});

export const removeHeteroSessionIdForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
): Record<string, string> => {
  const next = { ...metadata?.heteroSessionIdByWorkingDirectory };
  delete next[getHeteroWorkingDirectoryKey(workingDirectory)];
  return next;
};

export const removeHeteroSessionBindingKeyForWorkingDirectory = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
): Record<string, string> => {
  const next = { ...metadata?.heteroSessionBindingKeyByWorkingDirectory };
  delete next[getHeteroWorkingDirectoryKey(workingDirectory)];
  return next;
};

export interface HeteroSessionInOtherWorkingDirectory {
  bindingKey?: string;
  sessionId: string;
}

/**
 * Sessions this topic holds under working directories other than
 * `workingDirectory`, on the machine its live fields describe: the legacy
 * single session pinned elsewhere first, then the per-cwd map's other entries.
 *
 * Empty when the topic already has a session for `workingDirectory` (it resumes
 * that one) or when no cwd is known to run under.
 */
export const getHeteroSessionsInOtherWorkingDirectories = (
  metadata: ChatTopicMetadata | undefined,
  workingDirectory: string | undefined,
): HeteroSessionInOtherWorkingDirectory[] => {
  if (!metadata || !workingDirectory) return [];
  if (getHeteroSessionIdForWorkingDirectory(metadata, workingDirectory)) return [];

  const sessions: HeteroSessionInOtherWorkingDirectory[] = [];
  if (metadata.heteroSessionId && metadata.workingDirectory !== workingDirectory) {
    sessions.push({
      bindingKey: metadata.heteroSessionBindingKey,
      sessionId: metadata.heteroSessionId,
    });
  }

  const currentKey = getHeteroWorkingDirectoryKey(workingDirectory);
  for (const [key, sessionId] of Object.entries(metadata.heteroSessionIdByWorkingDirectory ?? {})) {
    if (key === currentKey || !sessionId) continue;
    if (sessions.some((session) => session.sessionId === sessionId)) continue;
    sessions.push({
      bindingKey: metadata.heteroSessionBindingKeyByWorkingDirectory?.[key],
      sessionId,
    });
  }

  return sessions;
};

/**
 * The CLI session the topic's most recent agent reply ran under, read from the
 * per-message `metadata.heteroSessionId` stamp. Unlike the per-cwd map, whose
 * key order is not kept by storage, this says which session holds the latest
 * turns.
 */
export const getLatestHeteroSessionId = (
  messages: Pick<UIChatMessage, 'metadata'>[] | undefined,
): string | undefined => {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const sessionId = messages![i].metadata?.heteroSessionId;
    if (sessionId) return sessionId;
  }
};
