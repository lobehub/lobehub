import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ModelIcon, ModelTag } from './index';

describe('anonymous model icon', () => {
  it.each(['avatar', 'mono', 'color'] as const)('renders the incognito mark as %s', (type) => {
    const { container } = render(<ModelIcon model={'stealth-cyber-v1'} type={type} />);

    expect(container.querySelector('.lucide-hat-glasses')).not.toBeNull();
  });

  it('hides the vendor mark even when the id contains a vendor keyword', () => {
    const { container } = render(<ModelIcon model={'stealth-gpt-v1'} />);

    expect(container.querySelector('.lucide-hat-glasses')).not.toBeNull();
    expect(container.querySelector('title')).toBeNull();
  });

  it('renders the incognito mark in the model tag', () => {
    const { container } = render(<ModelTag model={'stealth-cyber-v1'} />);

    expect(container.querySelector('.lucide-hat-glasses')).not.toBeNull();
    expect(container.textContent).toContain('stealth-cyber-v1');
  });

  it('keeps the vendor mark for other models', async () => {
    const { container, findByTitle } = render(<ModelIcon model={'claude-opus-5-6'} />);

    expect(await findByTitle('Claude', undefined, { timeout: 10_000 })).toBeTruthy();
    expect(container.querySelector('.lucide-hat-glasses')).toBeNull();
  }, 15_000);
});
