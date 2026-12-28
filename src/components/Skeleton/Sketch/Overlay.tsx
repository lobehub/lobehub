'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

const styles = stylex.create({
  overlay: {
    inset: 0,
    pointerEvents: 'none',
    position: 'absolute',
  },
  solid: {
    backgroundColor: cssVar.colorBgContainer,
  },
});

interface SketchOverlayProps {
  children: ReactNode;
  /** Covers what is under it, where that paints a blank page of its own. */
  solid?: boolean;
}

/** Lays a sketch over content that has to be mounted to load: an image, a frame, a web view. */
const SketchOverlay = ({ children, solid }: SketchOverlayProps) => (
  <div {...stylex.props(styles.overlay, solid && styles.solid)}>{children}</div>
);

export default SketchOverlay;
