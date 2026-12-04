import { TASK_TYPES, type TaskType, toTaskType } from '@lobechat/types';

export const TYPE_OPTION_DESCRIPTION = `Kind of work (${TASK_TYPES.join(', ')})`;

/** Validate `--type`; throws a message listing the accepted values. */
export const parseTaskTypeOption = (value: string | undefined): TaskType | undefined => {
  if (value === undefined) return undefined;
  const type = toTaskType(value.trim().toLowerCase());
  if (type) return type;
  throw new Error(`Invalid type "${value}". Must be one of: ${TASK_TYPES.join(', ')}`);
};
