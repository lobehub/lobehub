import * as stylex from '@stylexjs/stylex';

const embedded = 'iframe, video, audio, object, embed';

const styles = stylex.create({
  ghost: {
    bottom: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    left: 0,
    pointerEvents: 'none',
    position: 'absolute',
    transformOrigin: 'bottom left',
    userSelect: 'none',
  },
});

// The virtual row already has its final height. Reuse only the detached,
// visible DOM between two surviving items; never remount React tool cards.
// Each run contracts towards the header just above its next answer or steer.
export function animateFoldGhosts(
  row: HTMLElement,
  before: ReadonlyMap<Element, DOMRect>,
  viewport: DOMRect,
  timing: KeyframeAnimationOptions,
) {
  const bounds = row.getBoundingClientRect();
  const active = new Map<Animation, HTMLElement>();
  let outgoing: Element[] = [];

  const fold = (target: number) => {
    const last = before.get(outgoing.at(-1)!)!;
    const ghost = document.createElement('div');
    ghost.className = stylex.props(styles.ghost).className ?? '';
    ghost.setAttribute('inert', '');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.append(...outgoing);
    row.append(ghost);

    const frame = (bottom: number, scale: number, opacity: number) => ({
      opacity,
      transform: `translate(${last.left - bounds.left}px, ${bottom - bounds.top}px) scaleY(${scale})`,
      width: `${last.width}px`,
    });
    const animation = ghost.animate(
      [
        frame(last.bottom, 1, 1),
        { ...frame(last.bottom + (target - last.bottom) * 0.4, 0.65, 0.72), offset: 0.4 },
        frame(target, 0.06, 0),
      ],
      { ...timing, fill: 'forwards' },
    );
    active.set(animation, ghost);
    animation.onfinish = animation.oncancel = () => {
      active.delete(animation);
      ghost.remove();
    };
    outgoing = [];
  };

  for (const [child, rect] of before) {
    if (child.parentElement) {
      if (outgoing.length) fold(child.getBoundingClientRect().top);
    } else if (
      rect.bottom > viewport.top &&
      rect.top < viewport.bottom &&
      rect.height > 0 &&
      !child.matches(embedded) &&
      !child.querySelector(embedded)
    ) {
      outgoing.push(child);
    }
  }

  return disposeGhosts.bind(null, active);
}

function disposeGhosts(active: Map<Animation, HTMLElement>) {
  for (const [animation, ghost] of active) {
    animation.cancel();
    ghost.remove();
  }
  active.clear();
}
