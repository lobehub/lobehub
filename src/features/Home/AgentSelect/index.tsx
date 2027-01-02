'use client';

import { agentDisplayName } from '@lobechat/types';
import {
  Button,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronsUpDownIcon } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { DEFAULT_INBOX_AVATAR, DEFAULT_INBOX_TITLE } from '@/const/meta';
import { useFetchAgentList } from '@/hooks/useFetchAgentList';
import { agentService } from '@/services/agent';
import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import AgentList from './AgentList';
import { agentSelectTriggerMarker } from './markers.stylex';
import { useResolvedHomeAgentId, useSelectHomeAgent } from './useResolvedHomeAgentId';

const styles = stylex.create({
  chevron: {
    color: cssVar.colorTextDescription,
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', agentSelectTriggerMarker)]: 1,
      [stylex.when.ancestor('[data-popup-open]', agentSelectTriggerMarker)]: 1,
    },
    transition: `opacity 0.2s ${cssVar.motionEaseOut}`,
  },
  name: {
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: densityTokens['--lobe-density-line-height'],
  },
  popup: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',

    width: '360px',
    maxWidth: 'calc(100vw - 16px)',
  },
  trigger: {
    gap: '8px',
    justifyContent: 'flex-start',

    width: 'fit-content',
    minWidth: 0,
    maxWidth: '100%',
    height: 'auto',
    marginInlineStart: '-2px',
    padding: '2px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',

    backgroundColor: {
      'default': 'transparent',
      ':is([data-popup-open])': cssVar.colorFillTertiary,
    },
    backgroundImage: 'none',
  },
});

const AgentSelect = memo(() => {
  const { t } = useTranslation(['chat', 'common']);
  const [open, setOpen] = useState(false);
  const { compact } = useDensity();
  const { error, mutate } = useFetchAgentList();
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const selectHomeAgent = useSelectHomeAgent();
  const { agentId: resolvedAgentId, isInbox } = useResolvedHomeAgentId();
  const displayAgentId = resolvedAgentId ?? '';
  const inboxMeta = useAgentStore(agentSelectors.getAgentMetaById(inboxAgentId ?? ''));
  const sidebarItem = useHomeStore(homeAgentListSelectors.getAgentById(displayAgentId));
  const agentMapMeta = useAgentStore(agentSelectors.getAgentMetaById(displayAgentId));
  const showInboxFallback = isInbox || !resolvedAgentId;
  const displayMeta = showInboxFallback ? inboxMeta : (sidebarItem ?? agentMapMeta);
  const displayTitle = agentDisplayName(
    displayMeta,
    showInboxFallback ? DEFAULT_INBOX_TITLE : t('defaultSession', { ns: 'common' }),
  );
  const displayAvatar =
    (typeof displayMeta?.avatar === 'string' ? displayMeta.avatar : undefined) ||
    (showInboxFallback ? DEFAULT_INBOX_AVATAR : undefined);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
  }, []);

  const handleSelect = useCallback(
    (agentId: string) => {
      selectHomeAgent(agentId);
      setOpen(false);

      const agentState = useAgentStore.getState();
      if (agentState.agentMap[agentId]) return;

      agentService
        .getAgentConfigById(agentId)
        .then((config) => {
          if (config) agentState.internal_dispatchAgentMap(agentId, config);
        })
        .catch((error) => console.error('[AgentSelect] failed to prefetch agent config', error));
    },
    [selectHomeAgent],
  );

  return (
    <DropdownMenuRoot open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger>
        <Button
          aria-expanded={open}
          aria-haspopup={'menu'}
          className={stylex.props(styles.trigger, agentSelectTriggerMarker).className}
          variant={'ghost'}
        >
          <AgentAvatar
            agentId={showInboxFallback ? inboxAgentId : displayAgentId}
            avatar={displayAvatar}
            background={displayMeta?.backgroundColor || undefined}
            name={displayTitle}
            shape={'square'}
            size={compact ? 20 : 24}
          />
          <Text
            ellipsis
            className={stylex.props(styles.name).className}
            style={{ minWidth: 0 }}
            weight={600}
          >
            {displayTitle}
          </Text>
          <ChevronsUpDownIcon size="1em" {...stylex.props(styles.chevron)} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuPositioner placement={'bottomLeft'} sideOffset={8}>
          <DropdownMenuPopup className={stylex.props(styles.popup).className}>
            <AgentList
              activeAgentId={displayAgentId}
              error={error}
              onRetry={() => mutate()}
              onSelect={handleSelect}
            />
          </DropdownMenuPopup>
        </DropdownMenuPositioner>
      </DropdownMenuPortal>
    </DropdownMenuRoot>
  );
});

export default AgentSelect;
