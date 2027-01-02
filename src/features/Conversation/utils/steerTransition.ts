import { VLIST_CLASS_NAME } from '../ChatList/constants';

const DURATION = 260;

interface SteerTransition {
  messageId?: string;
  queueId: string;
  sourceY: number;
  started: number;
}

// A topic can be open in several panels. Only animate in the list the tray belongs to.
const transitions = new WeakMap<HTMLElement, SteerTransition>();

export const isSteerTransitionActive = (list: HTMLElement) => transitions.has(list);

const centerY = (node: HTMLElement) => {
  const { height, top } = node.getBoundingClientRect();
  return top + height / 2;
};

export const beginSteerTransition = (
  list: HTMLElement | null,
  source: HTMLElement,
  queueId: string,
) => {
  if (!list || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const transition: SteerTransition = {
    queueId,
    sourceY: centerY(source) + list.scrollTop,
    started: performance.now(),
  };
  transitions.set(list, transition);
  // A long reply has already consumed its spacer. Hold its scroll range
  // while the tray disappears and the virtualizer measures the bubble.
  list.style.setProperty('--conversation-steer-height', `calc(100% + ${list.scrollTop}px)`);
  setTimeout(() => {
    if (transitions.get(list) !== transition) return;
    list.style.removeProperty('--conversation-steer-height');
  }, DURATION);

  return {
    onPreview: (messageId: string) => {
      transition.messageId = messageId;
    },
    // A device can take seconds to stop. Smoothly follow the first new row
    // even then, without restarting the bubble animation.
    finish: () => {
      setTimeout(() => {
        if (transitions.get(list) === transition) transitions.delete(list);
      }, DURATION);
    },
  };
};

// Withdrawal, cancellation and acceptance can all replace the bubble's DOM.
// Continue the same animation clock when ownership changes, even in one frame.
export const animateSteerBubble = (node: HTMLElement | null) => {
  if (!node?.animate) return;
  const list = node.closest<HTMLElement>(`.${VLIST_CLASS_NAME}`);
  if (!list) return;
  const transition = transitions.get(list);
  if (!transition) return;
  const { messageId, queuedSteer } = node.dataset;
  if (queuedSteer !== transition.queueId && (!messageId || messageId !== transition.messageId))
    return;

  const elapsed = performance.now() - transition.started;
  if (elapsed >= DURATION) return;
  const distance = transition.sourceY - (centerY(node) + list.scrollTop);
  const animation = node.animate(
    [
      { opacity: 0.2, transform: `translateY(${distance}px)` },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: DURATION, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  );
  animation.currentTime = elapsed;
};
