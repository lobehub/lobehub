/**
 * @vitest-environment happy-dom
 */
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AgentRow } from './AgentRow';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/ToolTag', () => ({ default: () => null }));

describe('AgentRow', () => {
  it('draws the character an agent picked instead of taking the value for an image', () => {
    const { container } = render(<AgentRow avatar="agent-avatar:shield:geekblue" title="Helper" />);
    const character = container.querySelector('[data-shape][data-color]');

    expect(character?.getAttribute('data-shape')).toBe('shield');
    expect(character?.getAttribute('data-color')).toBe('geekblue');
  });
});
