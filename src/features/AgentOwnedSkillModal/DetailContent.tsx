'use client';

import { Button, Center, Empty, Flexbox } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { FileWarningIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton, SkillTabsSkeleton } from '@/components/Skeleton/SkillPage';
import SkillViewer from '@/features/SkillViewer';
import SkillTabs from '@/features/SkillViewer/SkillTabs';
import VersionTimeline from '@/features/SkillViewer/VersionTimeline';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { isTrpcErrorCode } from '@/utils/trpcError';

import { type AgentOwnedSkillDetailViewStore, createDetailViewStore } from './viewStore';

const CONTENT_ONLY = createDetailViewStore();

export interface AgentOwnedSkillDetailContentProps {
  agentId: string;
  skillId: string;
  /**
   * Which view to show; the header's history button switches it. Without one, as in a side
   * panel, the content and the history are tabs of their own and the surface around scrolls.
   */
  viewStore?: AgentOwnedSkillDetailViewStore;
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
  const view = useStore(viewStore ?? CONTENT_ONLY, (s) => s.view);
  const params = { agentId, skillId };
  const { error, revalidate } = agentOwnedSkillActions.useFetchSkillDetail(params);
  const skill = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillDetail(params));

  // The local copy outlives a skill deleted elsewhere: the server's answer wins.
  const notFound = isTrpcErrorCode(error, 'NOT_FOUND');

  if (!skill || notFound) {
    if (!error)
      return (
        <DelayedFallback>
          {viewStore ? <SkillContentSkeleton /> : <SkillTabsSkeleton />}
        </DelayedFallback>
      );

    return (
      <Center flex={1} gap={12} paddingBlock={24}>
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

  const entityId = `agent-owned-skill:${skill.id}:${skill.latestVersion ?? 0}`;

  if (!viewStore)
    return (
      <SkillTabs
        content={skill.skillMd}
        entityId={entityId}
        files={skill.files}
        key={skill.id}
        latestVersion={skill.latestVersion}
        versions={skill.versions}
      />
    );

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      {view === 'versions' ? (
        <VersionTimeline latestVersion={skill.latestVersion} versions={skill.versions} />
      ) : (
        <SkillViewer
          content={skill.skillMd}
          entityId={entityId}
          files={skill.files}
          filesPosition={'start'}
        />
      )}
    </Flexbox>
  );
};

export default AgentOwnedSkillDetailContent;
