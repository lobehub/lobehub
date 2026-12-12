'use client';

import { Center, Empty, Flexbox } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import Loading from '@/components/Loading/CircleLoading';
import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';

import AgentOwnedSkillDetailContent from './DetailContent';
import AgentOwnedSkillDetailHeader from './DetailHeader';
import { createDetailViewStore } from './viewStore';

/**
 * One of an agent's own skills on a page of its own (`/skills/:id`): the link a
 * `createSkill` / `updateSkill` result hands out. The id alone finds the owning
 * agent, then the page shows what the detail modal shows.
 */
const AgentOwnedSkillPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation('chat');
  const viewStore = useMemo(() => createDetailViewStore(), [id]);
  const { data, error } = useClientDataSWR(id ? ['agent-owned-skill-locate', id] : null, () =>
    agentSkillService.locateAgentOwned(id!),
  );

  if (!id || error)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
      </Center>
    );
  if (!data) return <Loading />;

  return (
    <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
      <Flexbox
        paddingBlock={12}
        paddingInline={16}
        style={{ borderBlockEnd: `1px solid ${cssVar.colorBorderSecondary}` }}
      >
        <AgentOwnedSkillDetailHeader
          agentId={data.agentId}
          fallbackTitle={data.name}
          skillId={data.id}
          viewStore={viewStore}
        />
      </Flexbox>
      <AgentOwnedSkillDetailContent
        agentId={data.agentId}
        skillId={data.id}
        viewStore={viewStore}
      />
    </Flexbox>
  );
});

AgentOwnedSkillPage.displayName = 'AgentOwnedSkillPage';

export default AgentOwnedSkillPage;
