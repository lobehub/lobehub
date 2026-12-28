'use client';

import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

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
    width: 16,
  },
});

/** A row in a Select's list that acts instead of selecting, in line with the options around it. */
export const SelectActionRow = ({ children }: { children: ReactNode }) => (
  // A press must not reach the list, which would close it.
  <div {...stylex.props(styles.action)} onPointerDown={(event) => event.stopPropagation()}>
    {children}
  </div>
);

/** The icon column every row of a device picker shares, whatever size its icon draws at. */
export const SelectRowIcon = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.icon)}>{children}</span>
);
