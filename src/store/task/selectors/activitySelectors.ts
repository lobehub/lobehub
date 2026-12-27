import type { TaskDetailActivity } from '@lobechat/types';

import type { TaskStoreState } from '../initialState';
import { taskDetailSelectors } from './detailSelectors';

const activeTaskActivities = (s: TaskStoreState): TaskDetailActivity[] => {
  const detail = taskDetailSelectors.activeTaskDetail(s);
  if (!detail?.activities) return [];

  return [...detail.activities].sort((a, b) => {
    const timeA = a.time ? new Date(a.time).getTime() : 0;
    const timeB = b.time ? new Date(b.time).getTime() : 0;
    return timeA - timeB;
  });
};

const activeTaskBriefs = (s: TaskStoreState): TaskDetailActivity[] =>
  activeTaskActivities(s).filter((a) => a.type === 'brief');

const activeTaskTopics = (s: TaskStoreState): TaskDetailActivity[] =>
  activeTaskActivities(s).filter((a) => a.type === 'topic');

/** The newest run of the active task — the one a result panel is about. */
const activeTaskLatestTopic = (s: TaskStoreState): TaskDetailActivity | undefined =>
  activeTaskTopics(s).at(-1);

const activeTaskComments = (s: TaskStoreState): TaskDetailActivity[] =>
  activeTaskActivities(s).filter((a) => a.type === 'comment');

/** Changes whenever a comment or a reply to a brief does. */
const activeTaskFeedbackKey = (s: TaskStoreState): string =>
  JSON.stringify(
    activeTaskActivities(s).flatMap((a) => {
      if (a.type === 'comment') return [[a.id, a.content]];
      return a.type === 'brief' && a.resolvedComment ? [[a.id, a.resolvedComment]] : [];
    }),
  );

const unresolvedBriefCount = (s: TaskStoreState): number =>
  activeTaskBriefs(s).filter((b) => !b.resolvedAction).length;

const hasUnresolvedBriefs = (s: TaskStoreState): boolean => unresolvedBriefCount(s) > 0;

const activeDrawerTopicActivity = (s: TaskStoreState): TaskDetailActivity | undefined => {
  const topicId = s.activeTopicDrawerTopicId;
  if (!topicId) return undefined;
  return activeTaskTopics(s).find((a) => a.id === topicId);
};

export const taskActivitySelectors = {
  activeDrawerTopicActivity,
  activeTaskActivities,
  activeTaskBriefs,
  activeTaskComments,
  activeTaskFeedbackKey,
  activeTaskLatestTopic,
  activeTaskTopics,
  hasUnresolvedBriefs,
  unresolvedBriefCount,
};
