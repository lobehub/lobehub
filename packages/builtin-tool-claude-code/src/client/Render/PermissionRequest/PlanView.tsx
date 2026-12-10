'use client';

import { Markdown } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

const styles = stylex.create({
  // Full height: the plan reads as part of Claude's reply, so the conversation
  // is its only scroll container.
  plan: {
    paddingBlock: '4px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
});

/** The plan Claude Code asks to approve, as it stays in the conversation. */
const PlanView = memo<{ plan: string }>(({ plan }) => (
  <div {...stylex.props(styles.plan)}>
    <Markdown variant={'chat'}>{plan}</Markdown>
  </div>
));

PlanView.displayName = 'CCPlanView';

export default PlanView;
