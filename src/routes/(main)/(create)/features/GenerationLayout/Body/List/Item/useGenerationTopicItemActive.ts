'use client';

/**
 * Per-item active flag for a generation topic row. Subscribing each row to the
 * raw `activeGenerationTopicId` re-rendered every mounted item on each topic
 * switch — with thousands of topics that froze the page for seconds
 * (issue #24074). A boolean subscription wakes only the previously and newly
 * selected rows.
 */
export const useGenerationTopicItemActive = (
  useStore: (selector: (state: any) => any) => any,
  topicId: string,
): boolean => useStore((s) => s.activeGenerationTopicId === topicId);
