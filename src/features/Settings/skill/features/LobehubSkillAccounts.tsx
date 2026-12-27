'use client';

import { Button, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import AccountRow from '@/features/Connectors/ConnectorDetail/AccountRow';
import { getRowBusyAction } from '@/features/Connectors/ConnectorDetail/accountsModel';
import ManageTooltip from '@/features/Connectors/ConnectorDetail/ManageTooltip';
import Section from '@/features/Connectors/ConnectorDetail/Section';
import { useAccountFlows } from '@/features/Connectors/ConnectorDetail/useAccountFlows';
import { useToolStore } from '@/store/tool';
import { lobehubSkillStoreSelectors } from '@/store/tool/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { useLobehubSkillScope } from './useLobehubSkillScope';

const styles = stylex.create({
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

interface LobehubSkillAccountsProps {
  canEdit: boolean;
  identifier: string;
  label: string;
}

/**
 * The connected accounts of a LobeHub built-in app. Their names come from the
 * provider, so there is no renaming. Shown where Market allows several, or
 * several are connected already; an app with its one account looks as before.
 * Mount it keyed by `identifier`.
 */
const LobehubSkillAccounts = ({ canEdit, identifier, label }: LobehubSkillAccountsProps) => {
  const { t } = useTranslation('tool');
  const server = useToolStore(lobehubSkillStoreSelectors.getServerByIdentifier(identifier));
  const connectAccount = useToolStore((s) => s.connectLobehubSkillAccount);
  const removeAccount = useToolStore((s) => s.removeLobehubSkillAccount);
  const useSupportsAccounts = useToolStore((s) => s.useFetchLobehubSkillSupportsAccounts);
  const scope = useLobehubSkillScope(server, label);

  // A borrowed connection is its owner's to manage, from their personal space
  const accounts = server?.isConnected && !server.reference ? server.accounts : undefined;
  const canAdd = useSupportsAccounts(identifier, !!accounts);

  const { busy, connect, failure, reauthorize, remove } = useAccountFlows({
    connect: ({ popup }) => connectAccount(identifier, { popup }),
    count: () => accounts?.length ?? 0,
    nameOf: (accountId) =>
      accountId
        ? lobehubSkillStoreSelectors.getAccountName(identifier, accountId)(useToolStore.getState())
        : undefined,
    reauthorize: (accountId, { popup }) => connectAccount(identifier, { accountId, popup }),
    remove: (accountId) => removeAccount(identifier, accountId),
  });

  if (!accounts?.length || (!canAdd && accounts.length < 2)) return null;

  const canManage = canEdit && scope.canManage;
  const disabledReason = canManage ? undefined : scope.manageReason;

  return (
    <Section
      label={t('connector.account.title')}
      extra={
        canAdd ? (
          <ManageTooltip title={disabledReason}>
            <Button
              disabled={!canManage || (!!busy && busy.kind !== 'connect')}
              icon={<Icon icon={PlusIcon} />}
              loading={busy?.kind === 'connect'}
              size={'small'}
              variant={'outline'}
              onClick={() => void connect()}
            >
              {t('connector.account.connectAnother')}
            </Button>
          </ManageTooltip>
        ) : undefined
      }
    >
      <div {...stylex.props(styles.list)}>
        {accounts.map((account, index) => (
          <AccountRow
            busyAction={getRowBusyAction(busy, account.id)}
            details={''}
            disabled={!canManage || !!busy}
            disabledReason={disabledReason}
            key={account.id}
            link={account}
            onReauthorize={() => void reauthorize(account)}
            // Workspaces borrow the first account, and lose it with it
            onRemove={() => remove(account, index === 0 ? scope.disconnectNote : undefined)}
          />
        ))}
      </div>
      {failure && <InlineErrorText>{failure}</InlineErrorText>}
      {canAdd && <div {...stylex.props(styles.hint)}>{t('connector.account.switchHint')}</div>}
    </Section>
  );
};

export default LobehubSkillAccounts;
