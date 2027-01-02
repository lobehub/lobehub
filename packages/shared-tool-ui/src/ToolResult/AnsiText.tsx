'use client';

import Anser from 'anser';
import { memo, useMemo } from 'react';

interface AnsiTextProps {
  text: string;
}

/** Terminal text with its colors and weights, inline: the caller brings the block. */
export const AnsiText = memo<AnsiTextProps>(({ text }) => {
  const segments = useMemo(
    () =>
      Anser.ansiToJson(text, {
        json: true,
        remove_empty: true,
        use_classes: false,
      }),
    [text],
  );

  return (
    <>
      {segments.map((seg, i) => {
        const decorations = seg.decorations ?? [];
        const isDim = decorations.includes('dim');
        const isBold = decorations.includes('bold');
        const isItalic = decorations.includes('italic');
        const isUnderline = decorations.includes('underline');
        const isStrike = decorations.includes('strikethrough');

        return (
          <span
            key={i}
            style={{
              background: seg.bg ? `rgb(${seg.bg})` : undefined,
              color: seg.fg ? `rgb(${seg.fg})` : undefined,
              fontStyle: isItalic ? 'italic' : undefined,
              fontWeight: isBold ? 600 : undefined,
              opacity: isDim ? 0.6 : undefined,
              textDecoration:
                [isUnderline && 'underline', isStrike && 'line-through']
                  .filter(Boolean)
                  .join(' ') || undefined,
            }}
          >
            {seg.content}
          </span>
        );
      })}
    </>
  );
});

AnsiText.displayName = 'AnsiText';
