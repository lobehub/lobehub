/**
 * What kind of work a task is. Agents fill it in when they create a task, so a
 * list of tasks can show each one's kind. Null when nobody set it. The column is
 * plain `text`: a new value is a change here only.
 */
export const TASK_TYPES = [
  'fix',
  'feature',
  'design',
  'improvement',
  'research',
  'writing',
  'testing',
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

/**
 * The type a model gave, or undefined when it is blank or unknown: an optional
 * hint must never be the reason a task is not created.
 */
export const toTaskType = (value: unknown): TaskType | undefined =>
  TASK_TYPES.find((type) => type === value);
