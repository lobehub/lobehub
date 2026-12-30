'use client';

import { type CredType } from '@lobechat/types';
import { Block, Empty, Flexbox, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useIsWorkspaceViewer } from '@/business/client/hooks/useIsWorkspaceViewer';
import VisibilityFilter, {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter';
import CreateCredButton from '@/features/Settings/creds/features/CreateCredButton';
import { createCreateCredModal } from '@/features/Settings/creds/features/CreateCredModal';
import { type CredFilter } from '@/features/Settings/creds/features/credFilter';
import MarketSignInGate from '@/features/Settings/creds/features/MarketSignInGate';
import { workspaceCredsApi as credsApi } from '@/features/Settings/creds/features/useCredsApi';
import VaultFilterBar from '@/features/Settings/creds/features/VaultFilterBar';
import WorkspaceCredsList from '@/features/Settings/creds/features/WorkspaceCredsList';
import { useMarketAuth } from '@/layout/AuthProvider/MarketAuth';

import { vaultStyles } from './vaultStyles';

interface WorkspaceVaultProps {
  /** The page tabs, at the left of the header row. */
  headerLeading: ReactNode;
}

/**
 * The vault tab of the workspace Environments & Vault page: every credential
 * the caller can use here — the shared ones (the
 * workspace's own and members' personal credentials published here) and the
 * caller's private ones, marked with a lock. Personal credentials are shared
 * in from the personal settings page ("Share to Workspace…").
 *
 * When the workspace has no Market organization yet (Community Profile not
 * completed), the backend returns NOT_FOUND and the section shows a setup
 * prompt.
 *
 * Like the other workspace resource lists it shows everything by default; the
 * header filter narrows it to the shared or the caller's private credentials.
 */
const WorkspaceVault = memo<WorkspaceVaultProps>(({ headerLeading }) => {
  const { t } = useTranslation('setting');
  const { isAuthenticated } = useMarketAuth();
  const isViewer = useIsWorkspaceViewer();
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilterValue>('all');
  const [filter, setFilter] = useState<CredFilter>({});

  // Shares its query key with the list inside WorkspaceCredsList, so
  // `refetch` here refreshes the list.
  const { data, error, isLoading, refetch } = credsApi.query.list.useQuery(undefined, {
    enabled: isAuthenticated,
    // No retry for NOT_FOUND — the org won't materialise on its own.
    // Cap retries for other errors (500s, network) so failures surface instead of looping.
    retry: (failureCount, err) => {
      const code = (err as { data?: { code?: string } })?.data?.code;
      if (code === 'NOT_FOUND') return false;
      return failureCount < 3;
    },
  });

  const orgMissing = isAuthenticated && !isLoading && error?.data?.code === 'NOT_FOUND';

  // New credentials are private, which any non-viewer member may create.
  const canCreate = !isViewer;

  const handleCreate = (type: CredType) => {
    if (!canCreate) return;
    createCreateCredModal({ credsApi, onSuccess: () => refetch(), type });
  };

  const createButton = <CreateCredButton disabled={!canCreate} onCreate={handleCreate} />;

  return (
    <Flexbox gap={16}>
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'} wrap={'wrap'}>
        {headerLeading}
        {isAuthenticated &&
          !orgMissing &&
          // Disabled buttons swallow hover events, so the tooltip needs the
          // span wrapper to fire (see the usePermission docstring pattern).
          (isViewer ? (
            <Tooltip title={t('creds.viewerHint')}>
              <span>{createButton}</span>
            </Tooltip>
          ) : (
            createButton
          ))}
      </Flexbox>
      {isAuthenticated && !orgMissing && (
        <VaultFilterBar
          // Counts follow the visibility filter, like the list below.
          value={filter}
          creds={(data?.data ?? []).filter((cred) =>
            matchesVisibilityFilter(cred.visibility === 'private', visibilityFilter),
          )}
          onChange={setFilter}
        >
          <VisibilityFilter value={visibilityFilter} onChange={setVisibilityFilter} />
        </VaultFilterBar>
      )}
      <Block className={stylex.props(vaultStyles.container).className} variant={'outlined'}>
        <MarketSignInGate>
          {orgMissing ? (
            <Flexbox align={'center'} justify={'center'} style={{ padding: 48 }}>
              <Empty description={t('creds.orgSetupRequired')} />
            </Flexbox>
          ) : (
            <WorkspaceCredsList
              credsApi={credsApi}
              filter={filter}
              visibilityFilter={visibilityFilter}
            />
          )}
        </MarketSignInGate>
      </Block>
    </Flexbox>
  );
});

WorkspaceVault.displayName = 'WorkspaceVault';

export default WorkspaceVault;
