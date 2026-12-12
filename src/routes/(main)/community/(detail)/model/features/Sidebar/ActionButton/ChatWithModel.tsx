'use client';

import { Button, DropdownMenu, SplitButton } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { ProviderIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

import { useDetailContext } from '../../DetailProvider';

const ChatWithModel = memo(() => {
  const { t } = useTranslation('discover');
  const { providers = [] } = useDetailContext();
  const includeLobeHub = providers.some((item) => item.id === 'lobehub');
  const navigate = useWorkspaceAwareNavigate();
  const list = providers.filter((provider) => provider.id !== 'lobehub');

  const items = list.map((item) => ({
    icon: <ProviderIcon provider={item.id} size={ICON_SIZE.xl} type={'avatar'} />,
    key: item.id,
    label: (
      <WorkspaceLink to={urlJoin('/marketplace/provider', item.id)}>
        {[item.name, t('models.guide')].join(' ')}
      </WorkspaceLink>
    ),
  }));

  const handleLobeHubChat = () => {
    navigate('/agent');
  };

  if (includeLobeHub)
    return (
      <SplitButton size={'large'} style={{ flex: 1, width: 'unset' }} variant={'primary'}>
        <SplitButton.Main style={{ flex: 1 }} onClick={handleLobeHubChat}>
          {t('models.chat')}
        </SplitButton.Main>
        <SplitButton.Menu items={items} popupProps={{ style: { minWidth: 267 } }} />
      </SplitButton>
    );

  if (items.length === 1)
    return (
      <WorkspaceLink style={{ flex: 1 }} to={urlJoin('/marketplace/provider', items[0].key)}>
        <Button block size={'large'} variant={'primary'}>
          {t('models.guide')}
        </Button>
      </WorkspaceLink>
    );

  return (
    <DropdownMenu data-no-highlight items={items}>
      <Button size={'large'} style={{ flex: 1, width: 'unset' }} variant={'primary'}>
        {t('models.guide')}
      </Button>
    </DropdownMenu>
  );
});

export default ChatWithModel;
