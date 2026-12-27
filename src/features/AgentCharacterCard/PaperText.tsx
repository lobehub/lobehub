'use client';

import type { StyleXStyles } from '@stylexjs/stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useRef, useState } from 'react';

import { sx } from '@/styles/sx';

import { paper } from './paper.stylex';

const styles = stylex.create({
  field: {
    'font': 'inherit',
    'color': 'inherit',
    'letterSpacing': 'inherit',
    'gridColumnStart': '1',
    'gridRowStart': '1',
    'appearance': 'none',
    'resize': 'none',
    'overflow': 'hidden',
    'width': '100%',
    'margin': 0,
    'padding': 0,
    'borderWidth': 0,
    'borderStyle': 'none',
    'borderColor': 'currentcolor',
    'outline': 'none',
    'backgroundColor': 'transparent',
    'textAlign': 'inherit',
    '::placeholder': { color: paper.faint },
  },
  // Same text in the same grid cell: it gives the field its height, in every browser.
  mirror: {
    gridColumnStart: '1',
    gridRowStart: '1',
    visibility: 'hidden',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
  root: {
    display: 'grid',
    minWidth: 0,
    borderRadius: '4px',
    outlineOffset: '4px',
    outlineStyle: 'solid',
    outlineWidth: '1px',
    outlineColor: {
      'default': 'transparent',
      ':focus-within': paper.outlineFocus,
      ':hover': paper.outlineHover,
    },
  },
  static: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
});

interface PaperTextProps {
  label: string;
  maxLength: number;
  onSave: (value: string) => Promise<void>;
  placeholder: string;
  readOnly?: boolean;
  value?: string;
  xstyle?: StyleXStyles;
}

/** Text printed on the card and edited where it stands; saved when the field is left. */
export const PaperText = memo<PaperTextProps>(
  ({ label, maxLength, onSave, placeholder, readOnly, value = '', xstyle }) => {
    // While editing, and until the server has it: `value` changes at once and goes back when the
    // save fails, so matching it does not mean the text is safe.
    const [draft, setDraft] = useState<string>();
    const sending = useRef<string>(undefined);
    const text = draft ?? value;

    if (readOnly) return value ? <div {...sx(styles.static, xstyle)}>{value}</div> : null;

    const save = async () => {
      if (draft === undefined) return;
      const next = draft.trim();
      // Already on its way: `value` matches, and the answer decides what happens to the draft.
      if (next === sending.current) return;
      if (next === value) {
        setDraft(undefined);
        return;
      }
      setDraft(next);
      sending.current = next;
      try {
        await onSave(next);
        setDraft((current) => (current === next ? undefined : current));
      } catch {
        // The store has reported it; the text stays, and leaving the field again sends it again.
      } finally {
        if (sending.current === next) sending.current = undefined;
      }
    };

    return (
      <div {...sx(styles.root, xstyle)}>
        <div aria-hidden {...stylex.props(styles.mirror)}>
          {text || placeholder}{' '}
        </div>
        <textarea
          aria-label={label}
          maxLength={maxLength}
          placeholder={placeholder}
          rows={1}
          value={text}
          {...stylex.props(styles.field)}
          onBlur={() => void save()}
          // One paragraph each: a line break would only push the picture away.
          onChange={(event) => setDraft(event.target.value.replaceAll('\n', ' '))}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </div>
    );
  },
);

PaperText.displayName = 'PaperText';
