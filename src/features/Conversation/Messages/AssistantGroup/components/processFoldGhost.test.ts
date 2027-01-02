/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from 'vitest';

import { animateFoldGhosts } from './processFoldGhost';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('keeps only visible outgoing tools as inert ghosts until their own fold ends', () => {
  const row = document.createElement('div');
  const group = document.createElement('div');
  row.append(group);
  document.body.append(row);
  const nodes = ['offscreen', 'search', 'steer', 'read', 'answer'].map((text) => {
    const node = document.createElement('div');
    node.textContent = text;
    group.append(node);
    return node;
  });
  const before = new Map(nodes.map((node, i) => [node, new DOMRect(0, i * 50 - 50, 160, 46)]));
  const animations: Animation[] = [];
  const animate = vi.fn(() => {
    const animation = { cancel: vi.fn() } as unknown as Animation;
    animations.push(animation);
    return animation;
  });
  vi.spyOn(Element.prototype, 'animate').mockImplementation(animate);
  const [, search, steer, read, answer] = nodes;
  group.replaceChildren('fold 1', steer!, 'fold 2', answer!);
  const stop = animateFoldGhosts(row, before, new DOMRect(0, 0, 160, 200), { duration: 300 });
  expect(row.textContent).not.toContain('offscreen');
  expect(search!.closest('[aria-hidden="true"]')?.hasAttribute('inert')).toBe(true);
  expect(read!.isConnected).toBe(true);
  expect(group.children).toHaveLength(2);
  expect(animations).toHaveLength(2);
  animations[0]!.onfinish?.call(animations[0]!, {} as AnimationPlaybackEvent);
  expect(row.contains(search!)).toBe(false);
  expect(row.contains(read!)).toBe(true);
  stop();
  expect(row.contains(read!)).toBe(false);
  expect(group.lastElementChild).toBe(answer);
});

it('does not reconnect embedded apps or create ghosts for tools above a long answer', () => {
  const row = document.createElement('div');
  const tool = document.createElement('div');
  const embed = document.createElement('div');
  embed.append(document.createElement('iframe'));
  const answer = document.createElement('div');
  row.append(answer);
  const before = new Map([
    [tool, new DOMRect(0, -240, 160, 240)],
    [embed, new DOMRect(0, 0, 160, 80)],
    [answer, new DOMRect(0, 80, 160, 800)],
  ]);
  const animate = vi.spyOn(Element.prototype, 'animate');
  animateFoldGhosts(row, before, new DOMRect(0, 0, 160, 200), { duration: 300 });
  expect(animate).not.toHaveBeenCalled();
  expect(row.childElementCount).toBe(1);
});
