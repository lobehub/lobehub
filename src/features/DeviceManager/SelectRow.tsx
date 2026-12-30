'use client';

import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

import { sx } from '@/styles/sx';

const styles = stylex.create({
  // A Select lists non-selectable rows as group labels, and the label adds the
  // same 8px side padding an option has. These rows bring that padding with
  // them, so the label's is taken back.
  action: { marginInline: -8 },
  icon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    width: 16,
    height: 16,
  },
  glyph: { display: 'flex' },
  // Cuts the icon away around the dot. A ring in the background colour would
  // show as a halo: the row sits on the popup, a hovered row or the trigger.
  glyphCut: {
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: '100%',
    maskImage: 'radial-gradient(circle at 14px 13px, transparent 4.5px, #000 5px)',
  },
  dot: {
    position: 'absolute',
    top: 10,
    left: 11,
    width: 6,
    height: 6,
    borderRadius: '50%',
  },
});

/** A row in a Select's list that acts instead of selecting, in line with the options around it. */
export const SelectActionRow = ({ children }: { children: ReactNode }) => (
  // A press must not reach the list, which would close it.
  <div {...stylex.props(styles.action)} onPointerDown={(event) => event.stopPropagation()}>
    {children}
  </div>
);

interface SelectRowIconProps {
  children: ReactNode;
  /** Puts a status dot on the icon's corner; the label names it for screen readers. */
  status?: { color: string; label: string };
}

/** The icon column every row of a device picker shares, whatever size its icon draws at. */
export const SelectRowIcon = ({ children, status }: SelectRowIconProps) => (
  <span {...stylex.props(styles.icon)}>
    <span {...stylex.props(styles.glyph, !!status && styles.glyphCut)}>{children}</span>
    {status && (
      <span
        aria-label={status.label}
        role={'img'}
        {...sx(styles.dot, { backgroundColor: status.color })}
      />
    )}
  </span>
);
