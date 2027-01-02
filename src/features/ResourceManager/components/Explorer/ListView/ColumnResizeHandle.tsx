'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';

import type { ListColumnWidths } from './ListItem/constants';

const styles = stylex.create({
  handle: {
    'cursor': 'col-resize',
    'userSelect': 'none',
    'position': 'absolute',
    'zIndex': 1,
    'insetBlock': 0,
    'insetInlineEnd': 0,
    'transform': 'translateX(-4px)',
    'display': 'flex',
    'alignItems': 'center',
    'justifyContent': 'center',
    'width': '16px',
    '::after': {
      content: "''",
      width: { 'default': '1.5px', ':hover': '3px' },
      height: 'calc(100% - 16px)',
      borderRadius: '1px',
      backgroundColor: { 'default': cssVar.colorBorder, ':hover': cssVar.colorPrimary },
      transition: 'all 0.2s',
    },
  },
  handleDragging: {
    '::after': {
      width: '3px !important',
      backgroundColor: `${cssVar.colorPrimary} !important`,
    },
  },
});

interface ColumnResizeHandleProps {
  column: keyof ListColumnWidths;
  currentWidth: number;
  maxWidth: number;
  minWidth: number;
  onResize: (width: number) => void;
}

const ColumnResizeHandle = memo<ColumnResizeHandleProps>(
  ({ column, currentWidth, minWidth, maxWidth, onResize }) => {
    const [isDragging, setIsDragging] = useState(false);
    const startXRef = useRef(0);
    const startWidthRef = useRef(0);
    const suppressClickRef = useRef<((event: MouseEvent) => void) | null>(null);

    const removeClickGuard = useCallback(() => {
      if (!suppressClickRef.current) return;

      document.removeEventListener('click', suppressClickRef.current, true);
      suppressClickRef.current = null;
    }, []);

    const handleMouseMove = useCallback(
      (e: MouseEvent) => {
        const delta = e.clientX - startXRef.current;
        const newWidth = Math.max(minWidth, Math.min(maxWidth, startWidthRef.current + delta));

        // Update width in real-time during drag
        onResize(newWidth);
      },
      [minWidth, maxWidth, onResize],
    );

    const handleMouseUp = useCallback(() => {
      setIsDragging(false);
      // Resizing usually releases the pointer outside the 16px handle, so the
      // browser dispatches the follow-up click on a common ancestor (the
      // column header). Keep the capture guard alive for that click, then
      // release it in case no click is dispatched at all.
      setTimeout(removeClickGuard, 0);
    }, [removeClickGuard]);

    const handleMouseDown = useCallback(
      (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();

        setIsDragging(true);
        startXRef.current = e.clientX;
        startWidthRef.current = currentWidth;

        // Catch the click that follows this drag before it reaches the
        // sortable column header, whatever element it is dispatched on.
        removeClickGuard();
        const suppressClick = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          removeClickGuard();
        };
        suppressClickRef.current = suppressClick;
        document.addEventListener('click', suppressClick, true);
      },
      [currentWidth, removeClickGuard],
    );

    useEffect(() => removeClickGuard, [removeClickGuard]);

    // Attach document-level event listeners when dragging
    useEffect(() => {
      if (isDragging) {
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);

        // Disable text selection and lock cursor during drag
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';

        return () => {
          document.removeEventListener('mousemove', handleMouseMove);
          document.removeEventListener('mouseup', handleMouseUp);
          document.body.style.userSelect = '';
          document.body.style.cursor = '';
        };
      }
    }, [isDragging, handleMouseMove, handleMouseUp]);

    return (
      <div
        data-column-resize-handle={column}
        {...stylex.props(styles.handle, isDragging && styles.handleDragging)}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={handleMouseDown}
      />
    );
  },
);

ColumnResizeHandle.displayName = 'ColumnResizeHandle';

export default ColumnResizeHandle;
