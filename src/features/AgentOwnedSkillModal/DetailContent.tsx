'use client';

import { Button, Center, Empty, Flexbox } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { FileWarningIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import SkillViewer from '@/features/SkillViewer';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { isTrpcErrorCode } from '@/utils/trpcError';

import VersionTimeline from './VersionTimeline';
import type { AgentOwnedSkillDetailViewStore } from './viewStore';

export interface AgentOwnedSkillDetailContentProps {
  agentId: string;
  skillId: string;
  /** Which view to show; the header's history button switches it. */
  viewStore: AgentOwnedSkillDetailViewStore;
}

/**
 * One of an agent's own skills, read-only: `SKILL.md` and the files beside it,
 * or its version history.
 */
const AgentOwnedSkillDetailContent = ({
  agentId,
  skillId,
  viewStore,
}: AgentOwnedSkillDetailContentProps) => {
  const { t } = useTranslation(['chat', 'common']);
  const view = useStore(viewStore, (s) => s.view);
  const params = { agentId, skillId };
  const { error, revalidate } = agentOwnedSkillActions.useFetchSkillDetail(params);
  const skill = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillDetail(params));

  // The local copy outlives a skill deleted elsewhere: the server's answer wins.
  const notFound = isTrpcErrorCode(error, 'NOT_FOUND');

  if (!skill || notFound) {
    if (!error)
      return (
        <DelayedFallback>
          <SkillContentSkeleton />
        </DelayedFallback>
      );

    return (
      <Center flex={1} gap={12}>
        <Empty
          icon={notFound ? SkillsIcon : FileWarningIcon}
          description={t(
            notFound ? 'agentOwnedSkill.detail.notFound' : 'agentSkillModal.loadFailed',
          )}
        />
        {!notFound && (
          <Button onClick={() => void revalidate()}>{t('retry', { ns: 'common' })}</Button>
        )}
      </Center>
    );
  }

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      {view === 'versions' ? (
        <VersionTimeline skill={skill} />
      ) : (
        <SkillViewer
          content={skill.skillMd}
          entityId={`agent-owned-skill:${skill.id}:${skill.latestVersion ?? 0}`}
          files={skill.files}
          filesPosition={'start'}
        />
      )}
    </Flexbox>
  );
};

export default AgentOwnedSkillDetailContent;
