import type { BriefItem } from '@lobechat/database/schemas';

export interface OnBriefResolvedParams {
  action?: string;
  /** The brief as the resolve wrote it, `metadata` included. */
  brief: BriefItem;
  comment?: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Follow-up for a brief the user just resolved through `BriefService.resolve`,
 * called after the write, whichever surface answered it (the inbox, a task
 * page, a mobile client). A brief raised somewhere else can carry its answer
 * back there. The default does nothing.
 */
export async function onBriefResolved(_params: OnBriefResolvedParams): Promise<void> {}
