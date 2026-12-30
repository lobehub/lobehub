'use client';

import { isDesktop } from '@lobechat/const';
import { Button, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import InlineErrorText from '@/components/InlineErrorText';
import type { ConnectorWithTools } from '@/store/tool/slices/connector';
import { densityTokens } from '@/styles/density.stylex';

import AccountRow from './AccountRow';
import { getAccountDetails, getAccountsSectionModel, getRowBusyAction } from './accountsModel';
import ManageTooltip from './ManageTooltip';
import Section from './Section';
import { useConnectorAccountFlows } from './useConnectorAccountFlows';

const styles = stylex.create({
  empty: {
    color: cssVar.colorTextSecondary,
    fontSize: 13,
    lineHeight: 1.6,
    paddingBlock: 20,
    paddingInline: densityTokens['--lobe-density-card-padding'],
    textAlign: 'center',
  },
  hint: {
    color: cssVar.colorTextDescription,
    fontSize: 12,
    lineHeight: 1.5,
  },
  list: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 8,
    borderStyle: 'solid',
    borderWidth: 1,
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
});

interface ConnectorAccountsProps {
  /** Account writes follow the connector's maintenance gate (`assertConnectorMaintainable`). */
  canManage: boolean;
  connector: ConnectorWithTools;
  /** Why the controls are disabled, shown on hover; absent while the gate is loading. */
  disabledReason?: string;
}

/**
 * The OAuth accounts connected to one connector. Each account is a `link_id`
 * the model picks by name once there is more than one, so the names here are
 * what the model reads. Mount it keyed by connector id so a running flow's
 * state never shows on another connector.
 */
const ConnectorAccounts = ({ canManage, connector, disabledReason }: ConnectorAccountsProps) => {
  const { t } = useTranslation('tool');
  const workspaceId = useActiveWorkspaceId();
  const { busy, connect, failure, reauthorize, remove, rename } =
    useConnectorAccountFlows(connector);

  const links = connector.links ?? [];
  const model = getAccountsSectionModel({ busy, canManage, connector, isDesktop });
  // A personal space has one member, so every account was authorized by the viewer.
  const formatAuthorizer = workspaceId
    ? (name: string) => t('connector.account.authorizedBy', { name })
    : undefined;

  const addButton = model.add && (
    <ManageTooltip title={disabledReason}>
      <Button
        disabled={!canManage || (!!busy && busy.kind !== 'connect')}
        icon={<Icon icon={PlusIcon} />}
        loading={busy?.kind === 'connect'}
        size={'small'}
        variant={model.add.primary ? 'primary' : 'outline'}
        onClick={() => void connect()}
      >
        {model.add.kind === 'connect'
          ? t('connector.account.connect')
          : t('connector.account.connectAnother')}
      </Button>
    </ManageTooltip>
  );

  return (
    <Section extra={addButton || undefined} label={t('connector.account.title')}>
      {model.empty ? (
        <div {...stylex.props(styles.list, styles.empty)}>{t('connector.account.empty')}</div>
      ) : (
        <div {...stylex.props(styles.list)}>
          {links.map((link) => (
            <AccountRow
              busyAction={getRowBusyAction(busy, link.id)}
              details={getAccountDetails(link, formatAuthorizer)}
              disabled={model.locked}
              disabledReason={disabledReason}
              key={link.id}
              link={link}
              onReauthorize={() => void reauthorize(link)}
              onRemove={() => remove(link)}
              onRename={() => rename(link)}
            />
          ))}
        </div>
      )}
      {failure && <InlineErrorText>{failure}</InlineErrorText>}
      {model.showNamingHint && (
        <div {...stylex.props(styles.hint)}>{t('connector.account.namingHint')}</div>
      )}
      {model.showSwitchHint && (
        <div {...stylex.props(styles.hint)}>{t('connector.account.switchHint')}</div>
      )}
    </Section>
  );
};

export default ConnectorAccounts;
