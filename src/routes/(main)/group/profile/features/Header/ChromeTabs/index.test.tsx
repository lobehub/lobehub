/**
 * @vitest-environment happy-dom
 */
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ChromeTabs from './index';

describe('ChromeTabs', () => {
  it('renders a generated AgentAvatar for member tabs without a custom avatar', () => {
    const { container } = render(
      <ChromeTabs
        activeId="agent-1"
        items={[
          { icon: <span data-testid="group-icon" />, id: 'group', title: 'Group Settings' },
          { id: 'agent-1', title: 'Researcher' },
        ]}
        onChange={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-testid="group-icon"]')).not.toBeNull();
    expect(container.querySelector('svg[aria-label="Researcher"]')).not.toBeNull();
  });
});
