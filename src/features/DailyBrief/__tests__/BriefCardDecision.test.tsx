import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import BriefCardDecision from '../BriefCardDecision';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

  it('renders nothing for an empty decision', () => {
    const { container } = render(<BriefCardDecision decision={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
