'use client';

import { cx, Icon, textStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowRight, X } from 'lucide-react';
import { Children, memo, type ReactNode } from 'react';

import { inspectorTextStyles, shinyTextStyles } from '../styles';

const styles = stylex.create({
  arrow: { flexShrink: 0, color: cssVar.colorTextQuaternary },
  code: { fontFamily: cssVar.fontFamilyCode, fontSize: '12px' },
  error: { color: cssVar.colorError },
  icon: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
  },
  figures: { flexShrink: 0, whiteSpace: 'nowrap' },
  figuresFolding: {
    overflow: 'hidden',
    flexShrink: 1,
    minWidth: '0',
    textOverflow: 'ellipsis',
  },
  figureGap: { marginInlineStart: '6px' },
  meta: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  muted: { color: cssVar.colorTextQuaternary },
  root: { gap: '6px' },
  subject: {
    overflow: 'hidden',
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: '0',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  subjectFirst: { flexShrink: 0, maxWidth: '16em' },
  subjectNode: { display: 'flex', alignItems: 'center' },
  title: { flexShrink: 0 },
  titleOnly: { overflow: 'hidden', flexShrink: 1, minWidth: '0', textOverflow: 'ellipsis' },
});

const MAX_FIXED_FIGURES = 3;

const isText = (node: ReactNode) => typeof node === 'string' || typeof node === 'number';
const isEmpty = (node: ReactNode) =>
  node === undefined || node === null || node === false || node === '';

export interface InspectorRowProps {
  /** The call is still running (or its arguments are streaming): the title shimmers. */
  active?: boolean;
  /** The subject is code — a command, a pattern, an identifier. Set it in the code font. */
  code?: boolean;
  /**
   * A failure the leading status icon cannot know about, such as a command that
   * ran but exited non-zero. Pass the reason (`exit 1`), or `true` for a cross.
   */
  error?: ReactNode;
  /**
   * A brand mark or an avatar that says *whose* action this is. Not for
   * decorating the action itself: the row already starts with a status icon.
   */
  icon?: ReactNode;
  /**
   * Trailing figures (`12 rows`, `+3 -1`, `exit 1`). Pass an array for several;
   * empty entries are dropped. No brackets, no separators.
   */
  meta?: ReactNode | ReactNode[];
  /** The call never ran to an end; the whole row steps back. */
  muted?: boolean;
  /** What the action is applied to. One subject per row; long text is ellipsized. */
  subject?: ReactNode;
  /** The subject's own mark, right before it: an agent's avatar, a skill's icon. */
  subjectIcon?: ReactNode;
  /**
   * The action, as a plain phrase. No trailing colon. Leave it out only when the
   * subject already says what is done (a step description written by the model).
   */
  title?: ReactNode;
  /** Where the subject goes: `subject → to` (rename, move, copy, hand over). */
  to?: ReactNode;
}

/**
 * The one layout for a tool-call title row: **action, subject, figures**.
 *
 *     Read file  src/index.ts  L1-40
 *     └ title    └ subject     └ meta
 *
 * Hierarchy comes from text color alone, so a run of twenty calls from ten
 * different tools still scans as one list. Every builtin Inspector and the
 * collapsed row render through it; a new Inspector picks what goes in each slot
 * and never brings its own chips, underlines or separators.
 */
export const InspectorRow = memo<InspectorRowProps>(
  ({ active, code, error, icon, meta, muted, subject, subjectIcon, title, to }) => {
    const hasSubject = !isEmpty(subject);
    const hasTitle = !isEmpty(title);
    const hasTo = !isEmpty(to);
    const figures = Children.toArray(meta).filter((item) => !isEmpty(item));
    // One or two figures keep their width and the subject gives way. A long list of them (every
    // field an edit changed) must not push the subject out, so there it is the list that folds.
    const crowded = figures.length > MAX_FIXED_FIGURES;

    const renderSubject = (node: ReactNode) => (
      <span
        title={isText(node) ? String(node) : undefined}
        className={cx(
          stylex.props(
            // First, so the subject's own color wins over the shimmer's tone.
            active && !hasTitle && shinyTextStyles.shinyText,
            styles.subject,
            !isText(node) && styles.subjectNode,
            crowded && styles.subjectFirst,
            code && styles.code,
            muted && styles.muted,
          ).className,
          active && !hasTitle && textStyles.shiny,
        )}
      >
        {node}
      </span>
    );

    return (
      <div {...stylex.props(inspectorTextStyles.root, styles.root)}>
        {!isEmpty(icon) && <span {...stylex.props(styles.icon)}>{icon}</span>}
        {hasTitle && (
          <span
            className={cx(
              stylex.props(
                // First, so a muted row keeps its muted color while it shimmers.
                active && shinyTextStyles.shinyText,
                hasSubject ? styles.title : styles.titleOnly,
                muted && styles.muted,
              ).className,
              active && textStyles.shiny,
            )}
          >
            {title}
          </span>
        )}
        {hasSubject && !isEmpty(subjectIcon) && (
          <span {...stylex.props(styles.icon)}>{subjectIcon}</span>
        )}
        {hasSubject && renderSubject(subject)}
        {hasTo && (
          <>
            <Icon className={stylex.props(styles.arrow).className} icon={ArrowRight} />
            {renderSubject(to)}
          </>
        )}
        {figures.length > 0 && (
          <span {...stylex.props(styles.figures, crowded && styles.figuresFolding)}>
            {figures.map((item, index) => (
              <span
                key={index}
                {...stylex.props(styles.meta, index > 0 && styles.figureGap, muted && styles.muted)}
              >
                {item}
              </span>
            ))}
          </span>
        )}
        {!isEmpty(error) && (
          <span {...stylex.props(styles.meta, styles.error)}>
            {error === true ? <Icon icon={X} /> : error}
          </span>
        )}
      </div>
    );
  },
);

InspectorRow.displayName = 'InspectorRow';
