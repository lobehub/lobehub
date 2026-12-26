'use client';

import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleArrowRight, CircleCheckBig, ListTodo } from 'lucide-react';
import { memo } from 'react';

import { InspectorRow } from '../InspectorRow';

/**
 * Visual state of a todo summary:
 * - inProgress: a step is currently running
 * - completedStep: no running step, show the most recently completed one
 * - allDone: every step is completed
 * - idle: nothing completed or running yet
 */
export type TodoSummaryState = 'allDone' | 'completedStep' | 'idle' | 'inProgress';

export interface TodoSummary {
  completed: number;
  /** Step text shown after the label (current step or last completed step) */
  detail?: string;
  state: TodoSummaryState;
  total: number;
}

const styles = stylex.create({
  header: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '10px',
    paddingInline: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  headerCount: {
    flexShrink: 0,
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: '999px',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  headerDetail: {
    overflow: 'hidden',
    minWidth: '0',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
  },
  headerLabel: {
    overflow: 'hidden',
    display: 'flex',
    flex: '1',
    gap: '0',
    alignItems: 'center',
    minWidth: '0',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const STATE_ICONS = {
  allDone: CircleCheckBig,
  completedStep: CircleCheckBig,
  idle: ListTodo,
  inProgress: CircleArrowRight,
} as const;

const stateColor = (state: TodoSummaryState) => {
  switch (state) {
    case 'inProgress': {
      return cssVar.colorInfo;
    }
    case 'idle': {
      return cssVar.colorTextSecondary;
    }
    default: {
      return cssVar.colorSuccess;
    }
  }
};

interface TodoSummaryContentProps {
  label: string;
  shiny?: boolean;
  summary: TodoSummary;
}

/** Inspector row of a todo tool: label, current step, `1/3`. */
export const TodoInspectorSummary = memo<TodoSummaryContentProps>(({ label, shiny, summary }) => {
  const { completed, detail, state, total } = summary;

  return (
    <InspectorRow
      active={shiny}
      meta={total > 0 && state !== 'allDone' && `${completed}/${total}`}
      subject={detail}
      title={label}
    />
  );
});

TodoInspectorSummary.displayName = 'TodoInspectorSummary';

/**
 * Header row for the expanded todo list panel:
 * state icon + "label: detail" + count badge on the right.
 */
export const TodoPanelHeader = memo<TodoSummaryContentProps>(({ label, summary }) => {
  const { completed, detail, state, total } = summary;

  return (
    <div {...stylex.props(styles.header)}>
      <Icon icon={STATE_ICONS[state]} style={{ color: stateColor(state), flexShrink: 0 }} />
      <div {...stylex.props(styles.headerLabel)}>
        <span>{label}</span>
        {detail && (
          <>
            <span>{': '}</span>
            <span {...stylex.props(styles.headerDetail)}>{detail}</span>
          </>
        )}
      </div>
      <span {...stylex.props(styles.headerCount)}>
        {completed}/{total}
      </span>
    </div>
  );
});

TodoPanelHeader.displayName = 'TodoPanelHeader';
