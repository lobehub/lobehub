'use client';

import { Button, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { PlusIcon, RefreshCwIcon } from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';

import {
  FeishuCliDisconnectButton,
  useFeishuCliConnect,
  useFeishuCliConnection,
} from '@/features/Connectors/FeishuCliConnect';
import { usePermission } from '@/hooks/usePermission';

import { CONNECT_ON_OPEN_PARAM } from './AppCatalog';
import type { MarketplaceApp } from './catalog';
import { CardSection } from './MarketCard';

/**
 * The header action of an app connected through its CLI (Feishu): Connect,
 * Continue (app created, not yet authorized) or Reconnect, each opening the
 * QR flow. Arriving with `?connect=1` (the catalog's `+`, or a link from
 * another client) opens it once the connection is known, then drops the flag
 * so a reload or Back does not open it again.
 */
export const CliConnectorConnectButton = memo(() => {
  const { t } = useTranslation(['discover', 'tool']);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { allowed: canCreate, reason } = usePermission('create_content');
  const connection = useFeishuCliConnection();
  const { modal, start } = useFeishuCliConnect(connection);
  const known = connection.ready || !!connection.error;
  const started = useRef(false);

  useEffect(() => {
    if (started.current || !known || params.get(CONNECT_ON_OPEN_PARAM) !== '1') return;
    started.current = true;
    const next = new URLSearchParams(params);
    next.delete(CONNECT_ON_OPEN_PARAM);
    setParams(next, { replace: true, state: location.state });
    if (canCreate) start();
    // Once per arrival, as soon as the connection is known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known]);

  const { state } = connection;
  const button = (
    <Button
      disabled={!canCreate || !known}
      icon={<Icon icon={state === 'none' ? PlusIcon : RefreshCwIcon} />}
      variant={state === 'expired' ? 'primary' : 'secondary'}
      onClick={start}
    >
      {state === 'none'
        ? t('apps.connect')
        : state === 'pending'
          ? t('connector.feishuCli.continue', { ns: 'tool' })
          : t('connector.feishuCli.reconnect', { ns: 'tool' })}
    </Button>
  );

  return (
    <>
      {/* A disabled button swallows hover, so the reason needs an anchor around it. */}
      {canCreate ? (
        button
      ) : (
        <Tooltip title={reason}>
          <span style={{ display: 'inline-flex' }}>{button}</span>
        </Tooltip>
      )}
      {modal}
    </>
  );
});

CliConnectorConnectButton.displayName = 'MarketplaceCliConnectorConnectButton';

/** Where the connection stands once there is one, with Disconnect. */
export const CliConnectorConnectionCard = memo<{ app: MarketplaceApp }>(({ app }) => {
  const { t } = useTranslation('tool');
  const { allowed: canEdit } = usePermission('edit_own_content');
  const connection = useFeishuCliConnection();
  if (connection.state === 'none') return null;

  return (
    <CardSection title={t('connector.feishuCli.connection')}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
        <Text
          style={{ minWidth: 0 }}
          type={connection.state === 'expired' ? 'warning' : 'secondary'}
        >
          {t(`connector.feishuCli.state.${connection.state}`)}
        </Text>
        <FeishuCliDisconnectButton
          disabled={!canEdit}
          name={app.name}
          onDisconnect={connection.disconnect}
        />
      </Flexbox>
    </CardSection>
  );
});

CliConnectorConnectionCard.displayName = 'MarketplaceCliConnectorConnectionCard';
