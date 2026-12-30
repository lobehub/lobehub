import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { projectReviewService } from '@/services/projectReview';
import type { ProjectDetail } from '@/store/project';
import { useProjectStore } from '@/store/project';

import type { MemberCandidate } from './memberSearch';
import { openTransferProjectModal } from './TransferProjectModal';
import { isPrivateTransfer } from './useProjectReview';

/**
 * Opens the transfer picker for a project. Admins pass the candidates they already loaded with
 * the member list; a creator without the admin role cannot load that list, so their candidates
 * come from the server on demand.
 */
export const useProjectTransfer = (
  project: Pick<ProjectDetail['project'], 'id' | 'userId' | 'visibility'>,
  onTransferred?: () => Promise<unknown>,
) => {
  const { t } = useTranslation('project');
  const transferProject = useProjectStore((s) => s.transferProject);

  return async (loaded?: MemberCandidate[]) => {
    // A private project's agents and libraries stay private to its creator, so it is made
    // public first.
    if (project.visibility === 'private') {
      toast.info(t('review.transfer.privateBlocked'));
      return;
    }
    let candidates = loaded;
    if (!candidates) {
      try {
        candidates = await projectReviewService.listTransferCandidates(project.id);
      } catch (error) {
        console.error('Failed to load transfer candidates', error);
        toast.error(t('review.transfer.error'));
        return;
      }
    }
    const offered = candidates;
    openTransferProjectModal({
      candidates: offered,
      onTransfer: async (userId) => {
        try {
          await transferProject(project.id, userId);
          await onTransferred?.();
        } catch (error) {
          console.error('Failed to transfer project', error);
          toast.error(
            t(
              isPrivateTransfer(error) ? 'review.transfer.privateBlocked' : 'review.transfer.error',
            ),
          );
          throw error;
        }
        const name = offered.find((member) => member.userId === userId)?.name;
        toast.success(t('review.transfer.success', { name }));
      },
    });
  };
};
