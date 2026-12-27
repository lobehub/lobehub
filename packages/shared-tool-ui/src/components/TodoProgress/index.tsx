'use client';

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
