import type { CreatorColumn } from '@/features/ResourceCreator/CreatorCell';
import type { DEFAULT_RESOURCE_MANAGER_COLUMN_WIDTHS } from '@/store/global/initialState';

export const FILE_DATE_WIDTH = 160;
export const FILE_SIZE_WIDTH = 140;
export const LIST_VIEW_MIN_WIDTH = 1040;
export const LIST_VIEW_MIN_WIDTH_IN_WORKSPACE = 1160;

export type ListColumnWidths = typeof DEFAULT_RESOURCE_MANAGER_COLUMN_WIDTHS;

/** Which stored width each creator column uses. */
export const CREATOR_WIDTH_KEYS = {
  agent: 'agent',
  creator: 'uploader',
} as const satisfies Record<CreatorColumn, keyof ListColumnWidths>;

/** A workspace lists the agent in a column of its own, next to the creator. */
export const getListViewMinWidth = (isWorkspace: boolean) =>
  isWorkspace ? LIST_VIEW_MIN_WIDTH_IN_WORKSPACE : LIST_VIEW_MIN_WIDTH;
