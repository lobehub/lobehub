import { describe, expect, it } from 'vitest';

import type { AddIdentityMemoryParams, UpdateIdentityMemoryParams } from '../../types';
import { getIdentityMemoryViewModel } from './identityMemoryViewModel';

const asAdd = (value: unknown) => value as AddIdentityMemoryParams;

describe('getIdentityMemoryViewModel', () => {
  it('derives the card content from a well-formed tool call', () => {
    const vm = getIdentityMemoryViewModel(
      asAdd({
        details: 'Mentioned while discussing infra work',
        summary: 'Maintains LobeHub',
        tags: ['open-source'],
        title: 'Trusted open-source maintainer',
        withIdentity: {
          description: 'Maintains the LobeHub monorepo and reviews most infra PRs.',
          episodicDate: '2026-08-03T10:00:00Z',
          extractedLabels: ['maintainer'],
          relationship: 'self',
          role: 'platform engineer',
          scoreConfidence: 0.9,
          sourceEvidence: 'I maintain LobeHub.',
          type: 'professional',
        },
      }),
    );

    expect(vm).toMatchObject({
      confidence: 90,
      description: 'Maintains the LobeHub monorepo and reviews most infra PRs.',
      episodicDate: '2026-08-03',
      hasIdentityContent: true,
      identityType: 'professional',
      isEmpty: false,
      labels: ['maintainer'],
      relationship: 'self',
      role: 'platform engineer',
      sourceEvidence: 'I maintain LobeHub.',
      tags: ['open-source'],
    });
  });

  it('keeps an unparseable episodic date instead of rendering Invalid Date', () => {
    const vm = getIdentityMemoryViewModel(
      asAdd({ withIdentity: { episodicDate: 'sometime last year' } }),
    );

    expect(vm.episodicDate).toBe('sometime last year');
  });

  it('normalizes scalars sent where arrays are expected', () => {
    const vm = getIdentityMemoryViewModel(
      asAdd({
        summary: 'Summary only',
        tags: 'open-source',
        withIdentity: { description: 'Still renders.', extractedLabels: 'maintainer' },
      }),
    );

    expect(vm.tags).toEqual([]);
    expect(vm.labels).toEqual([]);
    expect(vm.hasIdentityContent).toBe(true);
  });

  it('reports an empty view model while arguments are still streaming', () => {
    expect(getIdentityMemoryViewModel(asAdd({})).isEmpty).toBe(true);
    expect(getIdentityMemoryViewModel(undefined).isEmpty).toBe(true);
    expect(getIdentityMemoryViewModel(asAdd({ title: 'Maintainer' })).isEmpty).toBe(false);
  });
});

describe('getIdentityMemoryViewModel on an update', () => {
  it('keeps only the fields the update writes', () => {
    const set = {
      details: null,
      summary: null,
      tags: null,
      title: 'Principal engineer',
      withIdentity: { extractedLabels: [], role: 'principal engineer', scoreConfidence: 0 },
    } as unknown as UpdateIdentityMemoryParams['set'];
    const vm = getIdentityMemoryViewModel(set);

    expect(vm).toMatchObject({ confidence: 0, isEmpty: false, labels: [], tags: [] });
    expect(vm.title).toBe('Principal engineer');
    expect(vm.summary).toBeUndefined();
  });

  it('is empty when nothing was written', () => {
    expect(getIdentityMemoryViewModel(undefined).isEmpty).toBe(true);
  });
});
