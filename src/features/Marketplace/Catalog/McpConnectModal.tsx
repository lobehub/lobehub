'use client';

import { createModal, Flexbox, Text, useModalContext } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { MarketMcpInstallActions } from '@/features/MCPPluginDetail/MarketMcpInstallActions';
import type { DiscoverMcpItem } from '@/types/discover';

type ConnectableMcp = Pick<
  DiscoverMcpItem,
  'description' | 'haveCloudEndpoint' | 'identifier' | 'name'
>;

const McpConnectContent = ({
  description,
  haveCloudEndpoint,
  identifier,
  name,
}: ConnectableMcp) => {
  const { t } = useTranslation('setting');
  const { close } = useModalContext();

  return (
    <Flexbox gap={16}>
      {description && <Text type={'secondary'}>{description}</Text>}
      <MarketMcpInstallActions
        actionLabel={t('connectorMarket.action.connect')}
        haveCloudEndpoint={haveCloudEndpoint}
        identifier={identifier}
        name={name}
        onStartChat={close}
      />
    </Flexbox>
  );
};

export const openMcpConnectModal = (
  { description, haveCloudEndpoint, identifier, name }: ConnectableMcp,
  title: string,
) =>
  createModal({
    content: (
      <McpConnectContent
        description={description}
        haveCloudEndpoint={haveCloudEndpoint}
        identifier={identifier}
        name={name}
      />
    ),
    footer: null,
    title,
    width: 520,
  });
