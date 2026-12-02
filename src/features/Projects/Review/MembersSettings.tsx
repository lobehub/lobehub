import type { ProjectMemberRole } from '@lobechat/types';
import { Block, Button, confirmModal, Empty, Flexbox, Text, toast } from '@lobehub/ui';
import { ArrowLeftRightIcon, UserPlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import SkeletonBar from '@/components/Skeleton/Bar';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { projectReviewService } from '@/services/projectReview';
import type { ProjectDetail } from '@/store/project';
import { useProjectStore } from '@/store/project';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { useDensityTokens, useInterfaceDensity } from '@/styles/density';

import ProjectCreator from '../ProjectCreator';
import { openAddMemberModal } from './AddMemberModal';
import { MemberRow } from './MemberRow';
import { actorLast, transferCandidates } from './memberSearch';
import { openTransferProjectModal } from './TransferProjectModal';
import { isCreatorTransferFirst, isForbidden, useProjectMembers } from './useProjectReview';

interface MembersSettingsProps {
  project: Pick<ProjectDetail['project'], 'createdAt' | 'id' | 'userId' | 'visibility'>;
}

export function MembersSettings({ project }: MembersSettingsProps) {
  const { t } = useTranslation('project');
  const { pageTitleFontSize } = useDensityTokens();
  const compact = useInterfaceDensity() === 'compact';
  const projectId = project.id;
  const { data, error, mutate } = useProjectMembers(projectId);
  const actorId = useUserStore(userProfileSelectors.userId);
  const transferProject = useProjectStore((s) => s.transferProject);
  const navigate = useWorkspaceAwareNavigate();
  const [busyId, setBusyId] = useState<string>();

  if (isForbidden(error)) return <Empty description={t('review.accessForbidden')} />;
  if (error) return <AsyncError error={error} onRetry={() => mutate()} />;
  if (!data) return <SkeletonBar height={120} />;

  // A personal project has no workspace roles to set; it still shows who created it.
  if (!data.workspaceId)
    return (
      <Flexbox gap={20}>
        <Text fontSize={pageTitleFontSize} weight={600}>
          {t('review.members.title')}
        </Text>
        <Block variant="outlined">
          <ProjectCreator createdAt={project.createdAt} userId={project.userId} />
        </Block>
        <Text type="secondary">{t('review.members.workspaceOnly')}</Text>
      </Flexbox>
    );
  const availableMembers = data.availableMembers ?? [];
  const members = data.members ?? [];
  // A creator with a project role is tagged on that row instead of listed twice.
  const creatorHasRole = members.some((member) => member.userId === project.userId);

  const run = async (id: string, action: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await action();
      await mutate();
    } catch (error) {
      console.error('Failed to update project member', error);
      toast.error(t('review.members.updateError'));
    } finally {
      setBusyId(undefined);
    }
  };

  const add = async (userIds: string[], role: ProjectMemberRole) => {
    try {
      for (const userId of actorLast(userIds, actorId)) {
        await projectReviewService.setMemberRole(projectId, userId, role);
      }
    } catch (error) {
      console.error('Failed to add project members', error);
      toast.error(t('review.members.setRoleError'));
      throw error;
    } finally {
      // Members added before a failure still show up.
      await mutate();
    }
  };

  // Only its creator sees a private project, so handing one over takes it out of their reach.
  const isPrivate = project.visibility === 'private';
  const openTransfer = () => {
    const candidates = transferCandidates(data, project.userId);
    openTransferProjectModal({
      candidates,
      isPrivate,
      onTransfer: async (userId) => {
        try {
          await transferProject(projectId, userId, { losesAccess: isPrivate });
        } catch (error) {
          console.error('Failed to transfer project', error);
          toast.error(t('review.transfer.error'));
          throw error;
        }
        const name = candidates.find((member) => member.userId === userId)?.name;
        toast.success(t('review.transfer.success', { name }));
        if (isPrivate) navigate('/projects', { replace: true });
        else await mutate();
      },
    });
  };

  // The creator owns the project, so removing them first needs a new owner.
  const guideTransferFirst = () =>
    confirmModal({
      content: t('review.transfer.creatorFirstDescription'),
      okText: t('review.transfer.title'),
      onOk: openTransfer,
      title: t('review.transfer.creatorFirstTitle'),
    });

  const remove = (id: string, userId: string) => {
    if (userId === project.userId) return guideTransferFirst();
    confirmModal({
      content: t('review.members.removeConfirmDescription'),
      okButtonProps: { danger: true },
      okText: t('review.members.remove'),
      onOk: async () => {
        setBusyId(id);
        try {
          await projectReviewService.removeMember(projectId, userId);
          await mutate();
        } catch (error) {
          if (isCreatorTransferFirst(error)) return guideTransferFirst();
          console.error('Failed to remove project member', error);
          toast.error(t('review.members.removeError'));
        } finally {
          setBusyId(undefined);
        }
      },
      title: t('review.members.removeConfirmTitle'),
    });
  };

  return (
    <Flexbox gap={20}>
      <Flexbox horizontal align="flex-start" gap={16} justify="space-between">
        <Flexbox gap={6}>
          <Text fontSize={pageTitleFontSize} weight={600}>
            {t('review.members.title')}
          </Text>
          <Text type="secondary">{t('review.members.roleInheritance')}</Text>
        </Flexbox>
        <Flexbox horizontal gap={8} style={{ flexShrink: 0 }}>
          <Button icon={ArrowLeftRightIcon} onClick={openTransfer}>
            {t('review.transfer.title')}
          </Button>
          <Button
            icon={UserPlusIcon}
            variant="primary"
            onClick={() => openAddMemberModal({ candidates: availableMembers, onAdd: add })}
          >
            {t('review.members.add')}
          </Button>
        </Flexbox>
      </Flexbox>
      <Block variant="outlined">
        {!creatorHasRole && (
          <ProjectCreator
            createdAt={project.createdAt}
            userId={project.userId}
            actions={
              data.creatorLeft && (
                <Button onClick={guideTransferFirst}>{t('review.members.remove')}</Button>
              )
            }
          />
        )}
        {!members.length && (
          <Text style={{ padding: compact ? '8px 16px' : '12px 16px' }} type="secondary">
            {t('review.members.empty')}
          </Text>
        )}
        {members.map((member) => (
          <MemberRow
            busy={busyId === member.id}
            isCreator={member.userId === project.userId}
            key={member.id}
            member={member}
            onRemove={() => remove(member.id, member.userId)}
            onRoleChange={(next) =>
              run(member.id, () =>
                projectReviewService.setMemberRole(projectId, member.userId, next),
              )
            }
          />
        ))}
      </Block>
    </Flexbox>
  );
}
