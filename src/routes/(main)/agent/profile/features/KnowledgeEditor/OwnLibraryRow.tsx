'use client';

import { Icon, Spin, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { ChevronRightIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { usableBackground } from '@/components/Avatar/fallback';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentLibrary, useOpenAgentLibrary } from '@/features/LibraryGallery/useAgentLibrary';
import ItemRow from '@/features/ProfileEditor/ItemRow';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

/**
 * The agent's own knowledge base, first in its list. It has no switch and cannot be removed:
 * the agent always reads and writes it.
 */
const OwnLibraryRow = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation(['setting', 'file']);
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId), isEqual);
  const { isReady, library } = useAgentLibrary(agentId);
  const { open, opening } = useOpenAgentLibrary();
  const name = meta.title || t('docs.library.agentSpaces.untitled', { ns: 'file' });

  return (
    <ItemRow
      description={t('settingAgent.knowledgePage.own.desc')}
      title={t('settingAgent.knowledgePage.own.title', { name })}
      actions={
        opening ? <Spin size={'small'} /> : <Icon icon={ChevronRightIcon} size={ICON_SIZE.sm} />
      }
      icon={
        <AgentAvatar
          agentId={agentId}
          avatar={meta.avatar}
          background={usableBackground(meta.backgroundColor)}
          name={name}
          size={32}
        />
      }
      meta={
        isReady && (
          <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
            {t('docs.library.agentSpaces.items', { count: library?.itemCount ?? 0, ns: 'file' })}
          </Text>
        )
      }
      onClick={() => void open(library ?? { agentId })}
    />
  );
});

OwnLibraryRow.displayName = 'OwnLibraryRow';

export default OwnLibraryRow;
