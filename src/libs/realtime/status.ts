import type { RealtimeStatus, RealtimeTopic } from './hub';

/**
 * One status for a view that listens to several sources. Push only covers the view when every
 * source is live; a source that is off (no push here) wins over one still connecting, since that
 * view then relies on polling for good. No source at all is off.
 */
export const combineRealtimeStatus = (statuses: RealtimeStatus[]): RealtimeStatus => {
  if (statuses.length === 0 || statuses.includes('off')) return 'off';
  return statuses.every((status) => status === 'live') ? 'live' : 'connecting';
};

export interface TopicSources {
  /** Which gateway status applies: the run feed (`operation`) also covers other engines. */
  gateway?: 'operation' | 'user';
  resources: Array<{ id: string; type: string }>;
}

/** The sources a set of topics depends on, each resource once. */
export const topicSources = (topics: readonly RealtimeTopic[]): TopicSources => {
  let gateway: TopicSources['gateway'];
  const resources = new Map<string, { id: string; type: string }>();
  for (const topic of topics) {
    if (topic.kind === 'resource')
      resources.set(`${topic.type}:${topic.id}`, { id: topic.id, type: topic.type });
    else if (topic.kind === 'operation') gateway = 'operation';
    else gateway ??= 'user';
  }
  return { gateway, resources: [...resources.values()] };
};
