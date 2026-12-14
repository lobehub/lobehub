import { describe, expect, it } from 'vitest';

import { BRIEF_DECISION_LIMITS, normalizeBriefDecisionMetadata } from './decision';

describe('normalizeBriefDecisionMetadata', () => {
  it('keeps advice, evidence and draft, trimmed', () => {
    expect(
      normalizeBriefDecisionMetadata(
        {
          draft: { label: ' PR comment ', text: ' Thanks! Closing in favour of #24748. ' },
          recommendedAction: 'approve',
          refs: [
            {
              stats: [{ label: 'CI 12/12', tone: 'ok' }, { label: '0 reviews' }],
              subtitle: '#24765 · all green',
              title: ' release: v2.4.0 ',
              type: 'pr',
              url: 'https://github.com/lobehub/lobehub/pull/24765',
            },
          ],
          suggestion: ' Approve; I will watch canary for an hour. ',
        },
        ['approve', 'feedback'],
      ),
    ).toEqual({
      draft: { label: 'PR comment', text: 'Thanks! Closing in favour of #24748.' },
      recommendedAction: 'approve',
      refs: [
        {
          stats: [{ label: 'CI 12/12', tone: 'ok' }, { label: '0 reviews' }],
          subtitle: '#24765 · all green',
          title: 'release: v2.4.0',
          type: 'pr',
          url: 'https://github.com/lobehub/lobehub/pull/24765',
        },
      ],
      suggestion: 'Approve; I will watch canary for an hour.',
    });
  });

  it('drops unsafe links, unknown types and tones, and untitled refs', () => {
    expect(
      normalizeBriefDecisionMetadata({
        refs: [
          {
            stats: [{ label: 'x', tone: 'purple' }, { label: ' ' }],
            title: 'a',
            type: 'video',
            url: 'javascript:alert(1)',
          },
          { url: 'https://example.com' },
          'not a ref',
        ],
      }),
    ).toEqual({ refs: [{ stats: [{ label: 'x' }], title: 'a' }] });
  });

  it('drops a recommended action that names no button', () => {
    expect(
      normalizeBriefDecisionMetadata({ recommendedAction: 'merge', suggestion: 's' }, ['approve']),
    ).toEqual({ suggestion: 's' });
  });

  it('caps the number of refs', () => {
    const refs = Array.from({ length: 20 }, (_, i) => ({ title: `ref ${i}` }));
    expect(normalizeBriefDecisionMetadata({ refs })?.refs).toHaveLength(
      BRIEF_DECISION_LIMITS.maxRefs,
    );
  });

  it('returns undefined when nothing is left', () => {
    expect(normalizeBriefDecisionMetadata(undefined)).toBeUndefined();
    expect(normalizeBriefDecisionMetadata({ draft: { text: ' ' }, refs: [] })).toBeUndefined();
  });
});
