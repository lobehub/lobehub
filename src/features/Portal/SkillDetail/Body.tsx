'use client';

import { Button, Center, Empty, Flexbox } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { FileWarningIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import AgentOwnedSkillDetailContent from '@/features/AgentOwnedSkillModal/DetailContent';
import { LibrarySkillBody } from '@/features/SkillCenter/SkillBody';

import { usePortalSkill } from './context';

const Body = () => {
  const { t } = useTranslation(['chat', 'common']);
  const { agentId, failure, inLibrary, retry, skillId } = usePortalSkill();

  if (agentId || inLibrary)
    return (
      <Flexbox flex={1} style={{ minHeight: 0, overflowY: 'auto' }}>
        {agentId ? (
          <AgentOwnedSkillDetailContent agentId={agentId} skillId={skillId} />
        ) : (
          <LibrarySkillBody id={skillId} />
        )}
      </Flexbox>
    );

  if (!failure) return <ArticleSketch />;

  if (failure === 'notFound')
    return (
      <Center flex={1}>
        <Empty description={t('agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
      </Center>
    );

  return (
    <Center flex={1} gap={12}>
      <Empty description={t('agentSkillModal.loadFailed')} icon={FileWarningIcon} />
      <Button onClick={retry}>{t('retry', { ns: 'common' })}</Button>
    </Center>
  );
};

export default Body;
