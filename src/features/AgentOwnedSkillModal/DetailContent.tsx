'use client';

import { Button, Center, Empty, Flexbox, Segmented, Tag, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { FileWarningIcon, HistoryIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Loading from '@/components/Loading/CircleLoading';
import SkillViewer from '@/features/SkillViewer';
import type { AgentOwnedSkillDetail } from '@/services/skill';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { isTrpcErrorCode } from '@/utils/trpcError';

dayjs.extend(relativeTime);

type DetailTab = 'content' | 'versions';

export interface AgentOwnedSkillDetailContentProps {
  agentId: string;
  skillId: string;
}

const VersionList = memo<{ skill: AgentOwnedSkillDetail }>(({ skill }) => {
  const { t } = useTranslation('chat');

  if (skill.versions.length === 0)
    return (
      <Center flex={1} paddingBlock={24}>
        <Empty description={t('agentOwnedSkill.versions.empty')} icon={HistoryIcon} />
      </Center>
    );

  return (
    <Flexbox gap={4} paddingBlock={8} paddingInline={16} style={{ overflowY: 'auto' }}>
      {skill.versions.map((version) => (
        <Flexbox horizontal align={'baseline'} gap={12} key={version.id} paddingBlock={8}>
          <Text style={{ flex: 'none', minWidth: 32 }} weight={500}>
            {`v${version.version}`}
          </Text>
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text ellipsis={{ rows: 2 }} type={version.note ? undefined : 'secondary'}>
              {version.note || t('agentOwnedSkill.versions.noNote')}
            </Text>
            <Text
              fontSize={12}
              title={dayjs(version.createdAt).format('YYYY-MM-DD HH:mm')}
              type={'secondary'}
            >
              {dayjs(version.createdAt).fromNow()}
            </Text>
          </Flexbox>
          {version.version === skill.latestVersion && (
            <Tag size={'small'} style={{ flex: 'none' }}>
              {t('agentOwnedSkill.versions.current')}
            </Tag>
          )}
        </Flexbox>
      ))}
    </Flexbox>
  );
});

VersionList.displayName = 'AgentOwnedSkillVersionList';

/**
 * One of an agent's own skills, read-only: `SKILL.md` and the files beside it,
 * or its version history.
 */
const AgentOwnedSkillDetailContent = ({ agentId, skillId }: AgentOwnedSkillDetailContentProps) => {
  const { t } = useTranslation(['chat', 'common']);
  const [tab, setTab] = useState<DetailTab>('content');
  const params = { agentId, skillId };
  const { error, revalidate } = agentOwnedSkillActions.useFetchSkillDetail(params);
  const skill = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillDetail(params));

  if (!skill) {
    if (!error) return <Loading />;

    const notFound = isTrpcErrorCode(error, 'NOT_FOUND');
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
      <Flexbox flex={'none'} paddingBlock={8} paddingInline={16}>
        <Segmented
          size={'small'}
          value={tab}
          options={[
            { label: t('agentOwnedSkill.detail.tab.content'), value: 'content' },
            {
              label: t('agentOwnedSkill.detail.tab.versions', { count: skill.versions.length }),
              value: 'versions',
            },
          ]}
          onChange={(value) => setTab(value as DetailTab)}
        />
      </Flexbox>
      {tab === 'content' ? (
        <SkillViewer
          content={skill.skillMd}
          entityId={`agent-owned-skill:${skill.id}:${skill.latestVersion ?? 0}`}
          files={skill.files}
          filesPosition={'start'}
        />
      ) : (
        <VersionList skill={skill} />
      )}
    </Flexbox>
  );
};

export default AgentOwnedSkillDetailContent;
