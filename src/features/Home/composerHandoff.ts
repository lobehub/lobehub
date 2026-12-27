import { type RefObject, useLayoutEffect } from 'react';

/**
 * Home → conversation handoff for the composer.
 *
 * A Home send opens the conversation in place (the Home sidebar stays). To keep
 * it reading as one page, the conversation composer starts where the Home
 * composer was and slides down to its docked spot, while the message list fades
 * in above it. Home records where its composer sat just before navigating; the
 * conversation that mounts next plays the motion from there, once.
 */

/** Marks the Home composer card, so the send can measure it without a ref. */
export const HOME_COMPOSER_ATTRIBUTE = 'data-home-composer';

/** A handoff older than this belongs to a send whose conversation never mounted. */
const HANDOFF_TTL_MS = 3000;
const SLIDE_DURATION_MS = 420;
const FADE_DURATION_MS = 280;
const EASE_OUT = 'cubic-bezier(0.32, 0.72, 0, 1)';
/** Too close to bother: the composer is already about where it lands. */
const MIN_DISTANCE_PX = 4;

interface HandoffRect {
  height: number;
  top: number;
}

let pending: { at: number; rect: HandoffRect } | undefined;

const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now());

/** Records the Home composer's position right before a send leaves Home. */
export const markHomeComposerHandoff = () => {
  if (typeof document === 'undefined') return;
  const element = document.querySelector(`[${HOME_COMPOSER_ATTRIBUTE}]`);
  if (!element) return;

  const { height, top } = element.getBoundingClientRect();
  pending = { at: now(), rect: { height, top } };
};

const readPending = (): HandoffRect | undefined => {
  if (!pending) return;
  if (now() - pending.at > HANDOFF_TTL_MS) {
    pending = undefined;
    return;
  }

  return pending.rect;
};

/** Whether a fresh Home send is waiting for its conversation composer to mount. */
export const hasHomeComposerHandoff = () => !!readPending();

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Slides `composer` from the Home composer's spot to where it is laid out now,
 * and fades `content` in. Bottom edges line up, so the box reads as the same
 * card moving down rather than a new one appearing. A no-op without a fresh
 * handoff.
 */
export const playHomeComposerHandoff = (composer: HTMLElement, content?: HTMLElement | null) => {
  const from = readPending();
  // Consumed once, played or not: a later conversation must not replay it.
  pending = undefined;
  if (!from || prefersReducedMotion() || typeof composer.animate !== 'function') return;

  const to = composer.getBoundingClientRect();
  const offset = from.top + from.height - (to.top + to.height);
  if (Math.abs(offset) < MIN_DISTANCE_PX) return;

  composer.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }], {
    duration: SLIDE_DURATION_MS,
    easing: EASE_OUT,
  });
  content?.animate([{ opacity: 0 }, { opacity: 1 }], {
    delay: SLIDE_DURATION_MS / 3,
    duration: FADE_DURATION_MS,
    easing: 'ease-out',
    fill: 'backwards',
  });
};

/**
 * Plays the handoff once the conversation composer has a size. It can mount a few
 * frames after the conversation (agent config, lazy input), so this polls per frame
 * until it lands or the handoff goes stale. Reading instead of taking on mount keeps
 * it working under StrictMode's double effect run.
 */
export const useHomeComposerHandoff = (
  composerRef: RefObject<HTMLElement | null>,
  contentRef?: RefObject<HTMLElement | null>,
) => {
  useLayoutEffect(() => {
    if (!hasHomeComposerHandoff()) return;

    let frame = 0;
    const run = () => {
      const composer = composerRef.current;
      if (composer && composer.offsetHeight > 0) {
        playHomeComposerHandoff(composer, contentRef?.current);
        return;
      }
      if (hasHomeComposerHandoff()) frame = requestAnimationFrame(run);
    };
    run();

    return () => cancelAnimationFrame(frame);
  }, [composerRef, contentRef]);
};
