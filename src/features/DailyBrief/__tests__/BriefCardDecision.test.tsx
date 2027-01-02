import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import BriefCardDecision from '../BriefCardDecision';

const mockNavigate = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/business/client/hooks/useWorkspaces', () => ({ useWorkspaces: () => [] }));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => mockNavigate,
}));

describe('BriefCardDecision', () => {
  it('lays out advice, evidence and draft in their own blocks', () => {
    render(
      <BriefCardDecision
        decision={{
          draft: { label: 'PR comment', text: 'Closing in favour of #24748.' },
          refs: [
            {
              stats: [{ label: 'CI 12/12', tone: 'ok' }],
              subtitle: '#24765 · all green',
              title: 'release: v2.4.0',
              type: 'pr',
              url: 'https://github.com/o/r/pull/24765',
            },
            { title: 'No link here' },
          ],
          suggestion: 'Approve; I will watch canary.',
        }}
      />,
    );

    expect(screen.getByText('brief.decision.suggestion')).toBeInTheDocument();
    expect(screen.getByText('Approve; I will watch canary.')).toBeInTheDocument();
    expect(screen.getByText('brief.decision.refs')).toBeInTheDocument();
    expect(screen.getByText('release: v2.4.0').closest('a')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/24765',
    );
    expect(screen.getByText('No link here').closest('a')).toBeNull();
    expect(screen.getByText('CI 12/12')).toBeInTheDocument();
    expect(screen.getByText('PR comment')).toBeInTheDocument();
    expect(screen.queryByText('brief.decision.draft')).toBeNull();
  });

  it('shows what follows from the decision and what each answer means', () => {
    render(
      <BriefCardDecision
        decision={{ points: [{ label: 'If not', note: 'Open for 24 days', text: 'It stays.' }] }}
        actions={[
          {
            key: 'ours',
            label: 'Ours',
            note: 'One check left',
            points: [{ label: 'First', text: 'fix the check' }],
            type: 'resolve',
          },
          { key: 'feedback', label: 'Change something', type: 'comment' },
        ]}
      />,
    );

    for (const line of ['If not', 'It stays.', 'Open for 24 days', 'One check left'])
      expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.getByText('First: fix the check')).toBeInTheDocument();
    expect(screen.getAllByText('brief.decision.ifPicked')).toHaveLength(1);
  });

  it('shows nothing for a decision without details', () => {
    const { container } = render(
      <BriefCardDecision actions={[{ key: 'approve', label: 'Yes', type: 'resolve' }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows evidence that is not code: a quoted message, a figure and an in-app document', () => {
    render(
      <BriefCardDecision
        decision={{
          refs: [
            {
              quote: 'We will cancel unless the export bug is fixed this month.',
              subtitle: 'Customer A · email',
              title: 'Renewal email',
              type: 'message',
            },
            { stats: [{ label: '¥12k / yr' }], title: 'Order #8812', type: 'data' },
            { title: 'Refund policy', type: 'document', url: '/page/docs_abc' },
          ],
        }}
      />,
    );

    expect(
      screen.getByText('We will cancel unless the export bug is fixed this month.'),
    ).toBeInTheDocument();
    expect(screen.getByText('¥12k / yr')).toBeInTheDocument();

    const doc = screen.getByText('Refund policy').closest('a')!;
    expect(doc).toHaveAttribute(RENDERER_HANDLED_LINK_ATTR, 'true');
    expect(doc).not.toHaveAttribute('target');
    fireEvent.click(doc);
    expect(mockNavigate).toHaveBeenCalledWith('/page/docs_abc', undefined);
  });

  it('opens an outside link in a new tab without routing it', () => {
    mockNavigate.mockClear();
    render(
      <BriefCardDecision
        decision={{ refs: [{ title: 'Vendor quote', url: 'https://example.com/q.pdf' }] }}
      />,
    );

    const link = screen.getByText('Vendor quote').closest('a')!;
    expect(link).toHaveAttribute('target', '_blank');
    fireEvent.click(link);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('renders nothing for an empty decision', () => {
    const { container } = render(<BriefCardDecision decision={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
