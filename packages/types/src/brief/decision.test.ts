import { describe, expect, it } from 'vitest';

import {
  BRIEF_DECISION_LIMITS,
  normalizeBriefActions,
  normalizeBriefDecisionMetadata,
} from './decision';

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

  it('keeps non-code evidence: a quoted message, a figure and an in-app path', () => {
    expect(
      normalizeBriefDecisionMetadata({
        refs: [
          {
            quote: '  We will cancel unless the export bug is fixed this month.  ',
            subtitle: 'Customer A · email · Friday',
            title: 'Renewal email',
            type: 'message',
          },
          { stats: [{ label: '¥12k / yr' }], title: 'Order #8812', type: 'data' },
          { title: 'Refund policy', type: 'document', url: '/page/docs_abc' },
          { title: 'Old link type', type: 'url', url: 'https://example.com' },
        ],
      })?.refs,
    ).toEqual([
      {
        quote: 'We will cancel unless the export bug is fixed this month.',
        subtitle: 'Customer A · email · Friday',
        title: 'Renewal email',
        type: 'message',
      },
      { stats: [{ label: '¥12k / yr' }], title: 'Order #8812', type: 'data' },
      { title: 'Refund policy', type: 'document', url: '/page/docs_abc' },
      { title: 'Old link type', type: 'link', url: 'https://example.com' },
    ]);
  });

  it('drops paths that the URL parser would send to another host', () => {
    const refs = ['//evil.com/x', '/\\evil.com', '/\\/evil.com'].map((url) => ({
      title: url,
      url,
    }));
    expect(normalizeBriefDecisionMetadata({ refs })?.refs?.map((ref) => ref.url)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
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

describe('points', () => {
  const points = [
    { label: ' If not ', note: ' Open for 24 days ', text: ' Replies still start over. ' },
    { label: 'Risk', note: '  ', text: 'x'.repeat(500) },
    { label: 'No text' },
    { text: 'No label' },
    'not a point',
  ];

  it('keeps labelled lines, trimmed and capped', () => {
    const decision = normalizeBriefDecisionMetadata({ points });
    expect(decision).toEqual({
      points: [
        { label: 'If not', note: 'Open for 24 days', text: 'Replies still start over.' },
        { label: 'Risk', text: 'x'.repeat(BRIEF_DECISION_LIMITS.pointTextLength) },
      ],
    });
    expect(
      normalizeBriefDecisionMetadata({
        points: Array.from({ length: 9 }, () => ({ label: 'a', text: 'b' })),
      })?.points,
    ).toHaveLength(BRIEF_DECISION_LIMITS.maxPoints);
  });

  it('cleans what an action says about itself and leaves the rest of it alone', () => {
    expect(
      normalizeBriefActions([
        { key: 'ours', label: 'Ours', note: ' One check left ', points, type: 'resolve' },
        { key: 'open', label: 'Open', note: 7, points: 'no', type: 'link', url: '/task/T-1' },
      ]),
    ).toEqual([
      {
        key: 'ours',
        label: 'Ours',
        note: 'One check left',
        points: normalizeBriefDecisionMetadata({ points })?.points,
        type: 'resolve',
      },
      { key: 'open', label: 'Open', type: 'link', url: '/task/T-1' },
    ]);
  });
});
