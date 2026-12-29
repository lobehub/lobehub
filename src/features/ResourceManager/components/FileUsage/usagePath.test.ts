import { describe, expect, it } from 'vitest';

import { buildAgentDocumentPath } from '@/features/AgentDocumentPage/navigation';
import { docsPagePath } from '@/features/ResourceHome/paths';

import { fileUsagePath } from './usagePath';

const enabled = { channelsEnabled: true };

describe('fileUsagePath', () => {
  it('opens a topic through the topic route, which resolves its agent or group', () => {
    expect(
      fileUsagePath(
        {
          agentId: 'agt_1',
          agentSlug: null,
          agentTitle: null,
          groupId: null,
          id: 'tpc_1',
          kind: 'topic',
          referencedAt: null,
          title: 'Q4',
        },
        enabled,
      ),
    ).toBe('/topic/tpc_1');
  });

  it('opens a channel only when channels are enabled', () => {
    const usage = {
      id: 'chn_1',
      kind: 'channel',
      referencedAt: null,
      senderName: null,
      title: 'design',
    } as const;
    expect(fileUsagePath(usage, enabled)).toBe('/channels/chn_1');
    expect(fileUsagePath(usage, { channelsEnabled: false })).toBeUndefined();
  });

  it('opens generated media in the studio of its media type', () => {
    expect(
      fileUsagePath(
        { id: 'gt_1', kind: 'generation', mediaType: 'video', referencedAt: null, title: null },
        enabled,
      ),
    ).toBe('/video?topic=gt_1');
  });

  it("opens an agent's document that holds the file, and an agent's knowledge otherwise", () => {
    const agent = { id: 'agt_1', referencedAt: null, title: 'Research' };

    expect(
      fileUsagePath({ ...agent, documentId: 'docs_abc', kind: 'agentDocument' }, enabled),
    ).toBe(buildAgentDocumentPath('agt_1', 'docs_abc'));
    expect(fileUsagePath({ ...agent, kind: 'agent' }, enabled)).toBe('/agent/agt_1/knowledge');
  });

  it("does not link an agent's own document or a meeting", () => {
    expect(
      fileUsagePath(
        { id: 'docs_1', kind: 'document', referencedAt: null, sourceType: 'agent', title: 'Plan' },
        enabled,
      ),
    ).toBeUndefined();
    expect(
      fileUsagePath({ id: 'm1', kind: 'meeting', referencedAt: null, title: 'Sync' }, enabled),
    ).toBeUndefined();
  });

  it('opens a page built on the file in Docs, and a library by its explorer', () => {
    expect(
      fileUsagePath(
        { id: 'docs_1', kind: 'document', referencedAt: null, sourceType: 'api', title: 'Notes' },
        enabled,
      ),
    ).toBe(docsPagePath('docs_1'));
    expect(
      fileUsagePath(
        { id: 'kb_1', kind: 'knowledgeBase', referencedAt: null, title: 'Legal' },
        enabled,
      ),
    ).toBe('/resource/library/kb_1');
  });
});
