'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { coverPattern } from './coverColor';

// Every texture is drawn in the container color at low alpha: dots in
// --cover-ink, strokes in the lighter --cover-line, and dense strokes in
// --cover-faint, so none outshouts another.
const patterns = stylex.create({
  crosshatch: {
    backgroundImage:
      'repeating-linear-gradient(45deg, var(--cover-line) 0 1px, transparent 1px 10px), repeating-linear-gradient(-45deg, var(--cover-line) 0 1px, transparent 1px 10px)',
  },
  dots: {
    backgroundImage: 'radial-gradient(var(--cover-ink) 1px, transparent 1.5px)',
    backgroundSize: '10px 10px',
  },
  grid: {
    backgroundImage:
      'linear-gradient(var(--cover-faint) 1px, transparent 1px), linear-gradient(90deg, var(--cover-faint) 1px, transparent 1px)',
    backgroundSize: '16px 16px',
  },
  lines: {
    backgroundImage:
      'repeating-linear-gradient(0deg, var(--cover-faint) 0 1px, transparent 1px 8px)',
  },
  // Concentric arcs from the top-right corner, away from the avatar.
  rings: {
    backgroundImage:
      'repeating-radial-gradient(circle at 100% 0, var(--cover-line) 0 1px, transparent 1px 10px)',
  },
  scales: {
    backgroundImage:
      'radial-gradient(circle at 50% 0, transparent 6px, var(--cover-line) 6px 7px, transparent 7px)',
    backgroundSize: '14px 8px',
  },
  stagger: {
    backgroundImage:
      'radial-gradient(var(--cover-ink) 1.5px, transparent 2px), radial-gradient(var(--cover-ink) 1.5px, transparent 2px)',
    backgroundPosition: '0 0, 8px 8px',
    backgroundSize: '16px 16px',
  },
  stripes: {
    backgroundImage:
      'repeating-linear-gradient(45deg, var(--cover-line) 0 1px, transparent 1px 8px)',
  },
});

const styles = stylex.create({
  // Mixed toward the container color so it stays calm in both themes.
  color: (color: string) => ({
    backgroundColor: `color-mix(in srgb, ${color} 72%, ${cssVar.colorBgContainer})`,
  }),
  cover: {
    '--cover-faint': `color-mix(in srgb, ${cssVar.colorBgContainer} 15%, transparent)`,
    '--cover-ink': `color-mix(in srgb, ${cssVar.colorBgContainer} 30%, transparent)`,
    '--cover-line': `color-mix(in srgb, ${cssVar.colorBgContainer} 22%, transparent)`,
    'flex': 'none',
    'width': '100%',
    // The sampled color fades in over the neutral band.
    'transitionDuration': '0.3s',
    'transitionProperty': 'background-color',
  },
  image: (url: string) => ({
    backgroundImage: url,
    backgroundPosition: 'center',
    backgroundSize: 'cover',
  }),
  size: (height: number) => ({ height }),
});

interface AgentCoverProps {
  /** Picks the texture. */
  agentId: string;
  /** See `useAgentCoverColor`; neutral until an avatar image has been sampled. */
  color?: string;
  height: number;
  /** An uploaded profile cover replaces both the tint and the texture. */
  image?: string;
}

/**
 * Identity texture, not artwork: a straight-edged band tinted from the agent's
 * avatar, with a faint texture on top picked from the agent id.
 */
const AgentCover = memo<AgentCoverProps>(({ agentId, color, height, image }) => (
  <div
    {...stylex.props(
      styles.cover,
      styles.size(height),
      styles.color(color ?? cssVar.colorFill),
      image
        ? styles.image(`url(${JSON.stringify(image)})`)
        : patterns[coverPattern({ id: agentId })],
    )}
  />
));

AgentCover.displayName = 'AgentCover';

export default AgentCover;
