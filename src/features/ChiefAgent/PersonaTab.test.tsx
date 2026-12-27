import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CHIEF_AGENT_ARTWORKS } from './artwork';
import { createAgentPersonaTab } from './PersonaTab';

describe('createAgentPersonaTab', () => {
  const tab = createAgentPersonaTab('Illustration');
  const coco = CHIEF_AGENT_ARTWORKS.find((item) => item.id === 'coco')!;

  it('offers every illustrated persona and picks one as its picture URL', () => {
    const change = vi.fn();
    render(<>{tab.render(change, '')}</>);

    expect(screen.getAllByRole('radio')).toHaveLength(CHIEF_AGENT_ARTWORKS.length);

    fireEvent.click(screen.getByRole('radio', { name: 'coco' }));
    expect(change).toHaveBeenCalledWith(coco.avatar);
  });

  it('marks the persona the agent wears now', () => {
    render(<>{tab.render(vi.fn(), coco.avatar)}</>);

    expect(screen.getByRole('radio', { name: 'coco' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'byte' })).toHaveAttribute('aria-checked', 'false');
  });

  it('claims only persona pictures, so other avatars open on their own tab', () => {
    expect(tab.renderValue?.(coco.avatar, 24)).toBeTruthy();
    expect(tab.renderValue?.('agent-avatar:rocket:cyan', 24)).toBeUndefined();
    expect(tab.renderValue?.('https://example.com/upload.png', 24)).toBeUndefined();
  });
});
