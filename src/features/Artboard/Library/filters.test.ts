import { describe, expect, it } from 'vitest';

import {
  type ArtboardListFilterable,
  facetArtboards,
  filterArtboards,
  NO_PROJECT,
} from './filters';

const board = (patch: Partial<ArtboardListFilterable>): ArtboardListFilterable => ({
  description: null,
  phase: 'discuss',
  projectId: null,
  projectName: null,
  publishedUrl: null,
  title: 'Board',
  ...patch,
});

const items = [
  board({ projectId: 'prj_b', projectName: 'Billing', title: '结算页' }),
  board({ description: '新用户引导', projectId: 'prj_a', projectName: 'Onboarding' }),
  board({ phase: 'finalized', publishedUrl: 'https://x.test/a', title: '门户' }),
];

describe('artboard list filters', () => {
  it('counts projects by name with boards outside a project last', () => {
    const facets = facetArtboards(items);
    expect(facets.projects.map((p) => [p.key, p.count])).toEqual([
      ['prj_b', 1],
      ['prj_a', 1],
      [NO_PROJECT, 1],
    ]);
    expect(facets.phase).toEqual({ discuss: 2, finalized: 1 });
    expect(facets.visibility).toEqual({ private: 2, shared: 1 });
  });

  it('combines project, phase, visibility and a title or description search', () => {
    expect(filterArtboards(items, { project: NO_PROJECT, query: '' })).toHaveLength(1);
    expect(filterArtboards(items, { phase: 'discuss', query: '引导' })).toEqual([items[1]]);
    expect(filterArtboards(items, { query: '', visibility: 'shared' })).toEqual([items[2]]);
    expect(filterArtboards(items, { query: '  结算 ' })).toEqual([items[0]]);
  });
});
