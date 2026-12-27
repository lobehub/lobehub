import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { fileUsageMeta } from './usageMeta';

const t = ((key: string, options?: { date?: string; ns?: string }) =>
  options?.date
    ? `${key.split('.').at(-1)}(${options.date})`
    : `${options?.ns ? `${options.ns}:` : ''}${key.split('.').at(-1)}`) as unknown as TFunction<'file'>;
const now = new Date('2026-12-23T00:00:00Z');
const detail = { locale: 'en-US', now, t, variant: 'detail' } as const;

describe('fileUsageMeta', () => {
  it("names a topic's agent and when the file was referenced there", () => {
    expect(
      fileUsageMeta(
        {
          agentId: 'agt_1',
          agentSlug: null,
          agentTitle: 'Product helper',
          groupId: null,
          id: 'tpc_1',
          kind: 'topic',
          referencedAt: new Date('2026-12-13T08:00:00Z'),
          title: 'Launch',
        },
        detail,
      ),
    ).toBe('Product helper · referenced(Dec 13)');
  });

  it('names who sent a channel message, and adds the year for an earlier year', () => {
    expect(
      fileUsageMeta(
        {
          id: 'chn_1',
          kind: 'channel',
          referencedAt: new Date('2025-12-12T08:00:00Z'),
          senderName: 'Zhou Yu',
          title: 'design',
        },
        detail,
      ),
    ).toBe('Zhou Yu · channelMessage(Dec 12, 2025)');
  });

  it('says what a delete does to a library instead of when the file was added', () => {
    const usage = {
      id: 'kb_1',
      kind: 'knowledgeBase',
      referencedAt: new Date('2026-12-14T08:00:00Z'),
      title: 'Launch kit',
    } as const;

    expect(fileUsageMeta(usage, detail)).toBe('added(Dec 14)');
    expect(fileUsageMeta(usage, { ...detail, variant: 'delete' })).toBe('removedFromLibrary');
  });

  it('names an untitled agent the way the rest of the app does', () => {
    const topic = {
      agentId: 'agt_1',
      agentSlug: 'inbox',
      agentTitle: null,
      groupId: null,
      id: 'tpc_1',
      kind: 'topic',
      referencedAt: null,
      title: 'Launch',
    } as const;

    expect(fileUsageMeta(topic, detail)).toBe('chat:title');
    expect(fileUsageMeta({ ...topic, agentSlug: null }, detail)).toBe('common:defaultSession');
  });

  it('leaves out what is unknown', () => {
    expect(
      fileUsageMeta(
        {
          agentId: null,
          agentSlug: null,
          agentTitle: null,
          groupId: null,
          id: 'tpc_1',
          kind: 'topic',
          referencedAt: null,
          title: null,
        },
        detail,
      ),
    ).toBe('');
  });
});
