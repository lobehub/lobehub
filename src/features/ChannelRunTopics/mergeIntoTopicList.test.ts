import type { ChannelRunTopic, ChatTopic, GroupedTopic } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  mergeChannelRunTopicsIntoList,
  mergeChannelRunTopicsIntoTimeGroups,
} from './mergeIntoTopicList';

const NOW = new Date('2026-06-15T12:00:00');
const at = (iso: string) => new Date(iso).getTime();

const own = (id: string, iso: string, extra: Partial<ChatTopic> = {}): ChatTopic =>
  ({
    createdAt: at(iso),
    favorite: false,
    id,
    title: id,
    updatedAt: at(iso),
    ...extra,
  }) as ChatTopic;

const run = (id: string, iso: string, createdIso = iso): ChannelRunTopic => ({
  channel: { id: 'chn-1', projectId: null, title: 'general' },
  createdAt: new Date(createdIso),
  id,
  preview: null,
  requester: null,
  thread: null,
  title: id,
  totalCost: 0,
  totalTokens: 0,
  updatedAt: new Date(iso),
});

const ids = (rows: { topic: { id: string } }[]) => rows.map((row) => row.topic.id);

describe('mergeChannelRunTopicsIntoList', () => {
  it('interleaves Channel runs with own topics, newest first', () => {
    const rows = mergeChannelRunTopicsIntoList(
      [own('a', '2026-06-15T10:00:00'), own('c', '2026-06-13T10:00:00')],
      [run('b', '2026-06-14T10:00:00'), run('d', '2026-06-01T10:00:00')],
      'updatedAt',
    );
    expect(ids(rows)).toEqual(['a', 'b', 'c', 'd']);
    expect(rows.map((row) => row.kind)).toEqual(['topic', 'channelRun', 'topic', 'channelRun']);
  });

  it('orders by creation time when the list sorts by it', () => {
    const rows = mergeChannelRunTopicsIntoList(
      [own('a', '2026-06-14T10:00:00')],
      [run('b', '2026-06-15T10:00:00', '2026-06-10T10:00:00')],
      'createdAt',
    );
    expect(ids(rows)).toEqual(['a', 'b']);
  });

  it('keeps own topics as they are without Channel runs', () => {
    const topics = [own('b', '2026-06-01T10:00:00'), own('a', '2026-06-15T10:00:00')];
    expect(ids(mergeChannelRunTopicsIntoList(topics, [], 'updatedAt'))).toEqual(['b', 'a']);
  });
});

describe('mergeChannelRunTopicsIntoTimeGroups', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const groups: GroupedTopic[] = [
    { children: [own('fav', '2026-06-15T09:00:00', { favorite: true })], id: 'favorite' },
    { children: [own('today-1', '2026-06-15T11:00:00')], id: 'today' },
    { children: [own('old-1', '2026-03-10T11:00:00')], id: '2026-03' },
  ];

  it('returns the groups untouched without Channel runs', () => {
    expect(mergeChannelRunTopicsIntoTimeGroups(groups, [], 'updatedAt')).toBe(groups);
  });

  it('places runs in their time group and adds groups only runs fall in, in time order', () => {
    const merged = mergeChannelRunTopicsIntoTimeGroups(
      groups,
      [run('today-run', '2026-06-15T11:30:00'), run('yesterday-run', '2026-06-14T11:00:00')],
      'updatedAt',
    );

    expect(merged.map((group) => group.id)).toEqual(['favorite', 'today', 'yesterday', '2026-03']);
    expect(merged[0].rows).toBeUndefined();
    expect(ids(merged[1].rows!)).toEqual(['today-run', 'today-1']);
    expect(merged[2].children).toEqual([]);
    expect(ids(merged[2].rows!)).toEqual(['yesterday-run']);
    // A group no run falls in keeps rendering its own children.
    expect(merged[3].rows).toBeUndefined();
  });
});
