import { describe, expect, it } from 'vitest';

import type { ChatTopic } from '@/types/topic';

import { topicsToPrefetch } from './unreadPrefetch';

const topic = (id: string, value: Partial<ChatTopic> = {}) =>
  ({ id, status: 'unread', title: id, ...value }) as ChatTopic;

const ids = (topics: ChatTopic[]) => topics.map(({ id }) => id);

describe('topicsToPrefetch', () => {
  it('picks the topics that just became unread, five at most', () => {
    const fetched = [topic('seen'), topic('read', { status: 'active' }), topic('new')];

    expect(ids(topicsToPrefetch(fetched, [topic('seen')]))).toEqual(['new']);
    expect(
      topicsToPrefetch(
        Array.from({ length: 9 }, (_, i) => topic(`t${i}`)),
        undefined,
      ),
    ).toHaveLength(5);
  });

  it("skips a guest's Channel run, which the viewer cannot open", () => {
    const run = {
      channel: { id: 'c', projectId: null, title: 'c' },
      preview: null,
      requester: null,
      thread: null,
    };

    expect(
      ids(
        topicsToPrefetch(
          [
            topic('run', { channelRun: run }),
            topic('guest', { channelRun: { ...run, forGuest: true } }),
          ],
          undefined,
        ),
      ),
    ).toEqual(['run']);
  });
});
