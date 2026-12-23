'use client';

import { cx } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

import { inspectorTextStyles, shinyTextStyles } from '@/styles';

const styles = stylex.create({
  chip: {
    overflow: 'hidden',
    display: 'inline-flex',
    flexShrink: 1,
    gap: '6px',
    alignItems: 'center',
    minWidth: '0',
    maxWidth: '100%',
    marginInlineStart: '6px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '999px',
    backgroundColor: cssVar.colorBgContainer,
  },
  meta: {
    flexShrink: 0,
    marginInlineStart: '6px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  skillIcon: { flexShrink: 0, color: cssVar.colorTextDescription },
  skillName: {
    overflow: 'hidden',
    minWidth: '0',
    fontSize: '12px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface SkillInspectorProps {
  /** The API label, e.g. "Create skill". */
  label: string;
  /** Shimmer the label while arguments stream or the call runs. */
  loading?: boolean;
  /** Trailing metadata such as "v3" or "4 skills". */
  meta?: ReactNode;
  /** The skill the call is about, when known. */
  skillName?: string;
}

/** One header line shared by every skill authoring API: label, skill chip, metadata. */
export const SkillInspector = memo<SkillInspectorProps>(({ label, loading, meta, skillName }) => (
  <div className={inspectorTextStyles.root}>
    <span className={cx(loading && shinyTextStyles.shinyText)}>
      {label}
      {skillName ? ':' : ''}
    </span>
    {skillName && (
      <span {...stylex.props(styles.chip)}>
        <SkillsIcon className={stylex.props(styles.skillIcon).className} size={12} />
        <span {...stylex.props(styles.skillName)}>{skillName}</span>
      </span>
    )}
    {meta !== undefined && meta !== null && <span {...stylex.props(styles.meta)}>{meta}</span>}
  </div>
));

SkillInspector.displayName = 'SkillAuthoringInspector';
