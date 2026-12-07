import { isTrpcErrorCode } from '@/utils/trpcError';

export type DeleteArtboardOutcome = 'done' | 'failed' | 'forbidden' | 'gone';

export interface DeleteArtboardDeps {
  /** Drop the board's Work cards from every list kept on this device. */
  forgetWorks: (workIds: string[]) => unknown;
  /** Leave the view that showed the board: the page, the panel tab or the Works modal. */
  leave: () => void;
  notify: (outcome: DeleteArtboardOutcome) => void;
  remove: (id: string) => Promise<{ workIds: string[] }>;
}

/**
 * Delete a board from its header. A refused delete keeps the reader on the board and says why;
 * a board someone else already deleted is left like a deleted one.
 */
export const deleteArtboard = async (
  id: string,
  { forgetWorks, leave, notify, remove }: DeleteArtboardDeps,
) => {
  let workIds: string[];
  try {
    ({ workIds } = await remove(id));
  } catch (error) {
    if (isTrpcErrorCode(error, 'NOT_FOUND')) {
      leave();
      notify('gone');
      return;
    }
    notify(isTrpcErrorCode(error, 'FORBIDDEN') ? 'forbidden' : 'failed');
    return;
  }
  await forgetWorks(workIds);
  leave();
  notify('done');
};
