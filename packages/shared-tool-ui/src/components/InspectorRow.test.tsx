/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { InspectorRow } from './InspectorRow';

afterEach(cleanup);

describe('InspectorRow', () => {
  it('reads as action, subject, figures, with nothing between them', () => {
    const { container } = render(
      <InspectorRow meta={['12 rows', false, undefined, '+3']} subject="companies" title="Query" />,
    );

    expect(container.textContent).toBe('Querycompanies12 rows+3');
  });

  it('keeps the full subject reachable when it is ellipsized', () => {
    render(<InspectorRow subject="a very long query" title="Search" />);

    expect(screen.getByText('a very long query').getAttribute('title')).toBe('a very long query');
  });

  it('shows the reason of a failure the status icon does not know about', () => {
    render(<InspectorRow code error="exit 1" subject="ls missing-dir" title="Run command" />);

    expect(screen.getByText('exit 1')).toBeTruthy();
  });

  it('shows the title alone while the subject is still unknown', () => {
    const { container } = render(<InspectorRow active meta={false} subject="" title="Search" />);

    expect(container.textContent).toBe('Search');
  });
});
