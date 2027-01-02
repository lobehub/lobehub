import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AcceptanceEvidence } from '../Checks/types';
import { EvidenceGallery } from './EvidenceGallery';

vi.mock('./EvidenceImageStage', () => ({
  EvidenceImageStage: ({ alt }: { alt: string }) => <div data-testid={'stage'}>{alt}</div>,
}));

const shot = (id: string): AcceptanceEvidence =>
  ({
    description: `shot ${id}`,
    fileUrl: `https://example.com/${id}.png`,
    id,
    type: 'screenshot',
  }) as AcceptanceEvidence;

const items = [shot('a'), shot('b'), shot('c')];

const renderGallery = () =>
  render(
    <MemoryRouter>
      <EvidenceGallery items={items} />
    </MemoryRouter>,
  );

const stage = () => screen.getByTestId('stage').textContent;

afterEach(cleanup);

describe('EvidenceGallery', () => {
  it('steps through the pictures with the previous and next buttons', () => {
    renderGallery();
    const previous = screen.getByRole('button', { name: 'acceptance.review.previousImage' });
    const next = screen.getByRole('button', { name: 'acceptance.review.nextImage' });

    expect(stage()).toBe('shot a');
    expect(previous).toBeDisabled();

    fireEvent.click(next);
    fireEvent.click(next);
    expect(stage()).toBe('shot c');
    expect(next).toBeDisabled();

    fireEvent.click(previous);
    expect(stage()).toBe('shot b');
  });

  it('flips with the arrow keys while the pointer is over the gallery', () => {
    const { container } = renderGallery();
    const root = container.firstElementChild!;

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stage()).toBe('shot a');

    fireEvent.pointerEnter(root);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stage()).toBe('shot b');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(stage()).toBe('shot a');

    fireEvent.pointerLeave(root);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stage()).toBe('shot a');
  });

  it('flips with the arrow keys while focus is inside the gallery', () => {
    renderGallery();
    const thumb = screen.getAllByRole('button', { pressed: true })[0]!;
    thumb.focus();

    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    expect(stage()).toBe('shot b');
  });

  it('prioritizes the focused gallery over an earlier hovered gallery', () => {
    const firstItems = [shot('a1'), shot('a2')];
    const secondItems = [shot('b1'), shot('b2')];

    const { container } = render(
      <MemoryRouter>
        <div>
          <EvidenceGallery items={firstItems} />
          <EvidenceGallery items={secondItems} />
        </div>
      </MemoryRouter>,
    );

    const wrapper = container.firstElementChild!;
    const [firstRoot, secondRoot] = Array.from(wrapper.children);
    const stages = () => screen.getAllByTestId('stage').map((node) => node.textContent);

    // Leave the pointer over the earlier-mounted gallery A, then Tab into gallery B.
    fireEvent.pointerEnter(firstRoot!);
    const secondThumb = secondRoot!.querySelector('button[aria-pressed="true"]') as HTMLElement;
    secondThumb.focus();

    fireEvent.keyDown(secondThumb, { key: 'ArrowRight' });
    expect(stages()).toEqual(['shot a1', 'shot b2']);

    // Once focus leaves gallery B, the hovered gallery A takes arrow keys again.
    secondThumb.blur();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(stages()).toEqual(['shot a2', 'shot b2']);
  });
});
