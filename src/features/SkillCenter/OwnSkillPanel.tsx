'use client';

import { ActionIcon, Button, DropdownMenu, Empty, Flexbox, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { MoreHorizontalIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import PublishedTime from '@/components/PublishedTime';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { isTrpcErrorCode } from '@/utils/trpcError';

import NoteBox from './NoteBox';
import PanelHero from './PanelHero';
import { PanelContent } from './SidePanel';
import SkillFiles from './SkillFiles';
import type { Assistant, OwnSkill } from './useAssistants';

/** The latest versions; the rest are one click away. */
const SHOWN_VERSIONS = 3;

interface OwnSkillPanelProps {
  assistant: Assistant;
  onClose: () => void;
  onPromote: () => void;
  skill: OwnSkill;
}

/** A skill an assistant wrote for itself: nobody else has it until it joins the library. */
const OwnSkillPanel = ({ assistant, onClose, onPromote, skill }: OwnSkillPanelProps) => {
  const { t } = useTranslation(['setting', 'chat', 'common']);
  const [all, setAll] = useState(false);
  const params = { agentId: skill.agentId, skillId: skill.id };
  const { error, revalidate } = agentOwnedSkillActions.useFetchSkillDetail(params);
  const detail = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillDetail(params));
  const { buildMenuItems } = useAgentOwnedSkillMenu(skill.agentId, assistant.mine, onClose);
  const missing = isTrpcErrorCode(error, 'NOT_FOUND');
  const versions = detail?.versions ?? [];
  const menu = buildMenuItems({ id: skill.id, name: skill.title || skill.name }).filter(
    // The notice below has the button.
    (item) => !!item && 'key' in item && item.key === 'delete',
  );

  return (
    <PanelContent
      actions={
        menu.length > 0 && (
          <DropdownMenu items={menu} placement={'bottomRight'}>
            <ActionIcon icon={MoreHorizontalIcon} size={'small'} title={t('common:more')} />
          </DropdownMenu>
        )
      }
      onClose={onClose}
    >
      <Flexbox gap={20} padding={16}>
        <PanelHero
          description={skill.description}
          name={skill.name}
          title={skill.title || skill.name}
        />
        <NoteBox row>
          <AgentAvatar
            agentId={assistant.id}
            avatar={assistant.avatar}
            background={assistant.backgroundColor}
            name={assistant.name}
            size={20}
          />
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text fontSize={13}>{t('skillCenter.own.only', { name: assistant.name })}</Text>
            {assistant.mine && (
              <Text fontSize={12} type={'secondary'}>
                {t('skillCenter.own.promoteDesc')}
              </Text>
            )}
          </Flexbox>
          {assistant.mine && (
            <Button
              size={'small'}
              style={{ flex: 'none' }}
              variant={'secondary'}
              onClick={onPromote}
            >
              {t('chat:agentOwnedSkill.action.promote')}
            </Button>
          )}
        </NoteBox>
        {versions.length > 0 && (
          <Flexbox gap={8}>
            <Text fontSize={12} type={'secondary'}>
              {t('skillCenter.own.versions')}
            </Text>
            {(all ? versions : versions.slice(0, SHOWN_VERSIONS)).map((version) => (
              <Flexbox horizontal align={'baseline'} gap={12} key={version.id}>
                <Text fontSize={13} style={{ flex: 'none' }} type={'secondary'}>
                  {t('skillCenter.own.version', { version: version.version })}
                </Text>
                <Text ellipsis fontSize={13} style={{ flex: 1, minWidth: 0 }}>
                  {version.note || t('chat:agentOwnedSkill.versions.noNote')}
                </Text>
                <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                  {version.version === detail?.latestVersion ? (
                    t('chat:agentOwnedSkill.versions.current')
                  ) : (
                    <PublishedTime
                      date={new Date(version.createdAt).toISOString()}
                      style={{ color: 'inherit' }}
                    />
                  )}
                </Text>
              </Flexbox>
            ))}
            {!all && versions.length > SHOWN_VERSIONS && (
              <Button
                size={'small'}
                style={{ alignSelf: 'flex-start' }}
                type={'text'}
                onClick={() => setAll(true)}
              >
                {t('skillCenter.own.allVersions', { count: versions.length })}
              </Button>
            )}
          </Flexbox>
        )}
        {missing ? (
          <Empty description={t('chat:agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
        ) : detail ? (
          <SkillFiles content={detail.skillMd} files={detail.files} />
        ) : error ? (
          <AsyncError error={error} variant={'block'} onRetry={() => void revalidate()} />
        ) : (
          <DelayedFallback>
            <SkillContentSkeleton />
          </DelayedFallback>
        )}
      </Flexbox>
    </PanelContent>
  );
};

OwnSkillPanel.displayName = 'OwnSkillPanel';

export default OwnSkillPanel;
