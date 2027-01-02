import { LayersEnum } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { formatMemoryListResults } from './formatListResults';

describe('formatMemoryListResults', () => {
  it('formats an empty page with pagination metadata', () => {
    const output = formatMemoryListResults({
      hasMore: false,
      items: [],
      layer: LayersEnum.Context,
      page: 1,
      pageSize: 20,
      total: 0,
    });

    expect(output).toBe(
      '<memories layer="context" page="1" pageSize="20" returned="0" total="0" hasMore="false">\n' +
        '  <status>No memories found in this layer.</status>\n' +
        '</memories>',
    );
  });

  it('formats paginated context items with layer ids and hasMore', () => {
    const output = formatMemoryListResults({
      hasMore: true,
      items: [
        {
          capturedAt: '2026-06-01T00:00:00.000Z',
          content: 'Rebuilding the website.',
          id: 'ctx_1',
          scoreImpact: 0.8,
          scoreUrgency: 0.6,
          status: 'ongoing',
          tags: ['web', 'launch'],
          title: 'Website rebuild',
          type: 'project',
        },
      ],
      layer: LayersEnum.Context,
      page: 1,
      pageSize: 1,
      total: 3,
    });

    expect(output).toContain(
      '<memories layer="context" page="1" pageSize="1" returned="1" total="3" hasMore="true">',
    );
    expect(output).toContain(
      '<context id="ctx_1" title="Website rebuild" type="project" status="ongoing" urgency=0.6 impact=0.8 capturedAt="2026-06-01T00:00:00.000Z" tags="web, launch">Rebuilding the website.</context>',
    );
  });

  it('formats preference, identity, and activity layers with their layer tags', () => {
    const pref = formatMemoryListResults({
      hasMore: false,
      items: [
        {
          content: 'Prefer concise answers.',
          id: 'pref_1',
          scorePriority: 0.9,
          type: 'communication',
        },
      ],
      layer: LayersEnum.Preference,
      page: 1,
      pageSize: 20,
      total: 1,
    });
    expect(pref).toContain(
      '<preference id="pref_1" type="communication" priority=0.9>Prefer concise answers.</preference>',
    );

    const ident = formatMemoryListResults({
      hasMore: false,
      items: [
        {
          content: 'Platform engineer.',
          id: 'ident_1',
          relationship: 'self',
          role: 'engineer',
          type: 'professional',
        },
      ],
      layer: LayersEnum.Identity,
      page: 1,
      pageSize: 20,
      total: 1,
    });
    expect(ident).toContain(
      '<identity id="ident_1" type="professional" relationship="self" role="engineer">Platform engineer.</identity>',
    );

    const act = formatMemoryListResults({
      hasMore: false,
      items: [
        {
          content: 'Deployed v2.3.',
          feedback: 'Went smoothly.',
          id: 'act_1',
          startsAt: '2026-06-02T10:00:00.000Z',
          status: 'completed',
          type: 'work',
        },
      ],
      layer: LayersEnum.Activity,
      page: 1,
      pageSize: 20,
      total: 1,
    });
    expect(act).toContain(
      '<activity id="act_1" type="work" status="completed" startsAt="2026-06-02T10:00:00.000Z">',
    );
    expect(act).toContain('<narrative>Deployed v2.3.</narrative>');
    expect(act).toContain('<feedback>Went smoothly.</feedback>');
  });
});
