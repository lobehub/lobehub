import { Flexbox } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import SettingHeader from '@/features/Settings/features/SettingHeader';
import SettingsPageActions from '@/features/Settings/features/SettingsPageActions';
import { usePermission } from '@/hooks/usePermission';

import CreateAppButton from './features/CreateAppButton';
import OAuthApps from './features/OAuthApps';
import RegistrationTokenButton from './features/RegistrationToken';
import { useOAuthAppList } from './features/useOAuthAppList';

const Page = ({ showSettingHeader = true }: { showSettingHeader?: boolean }) => {
  const { t } = useTranslation('auth');
  const { allowed: hasEditPermission } = usePermission('create_content');
  const activeWorkspaceId = useActiveWorkspaceId();
  // Same Admin-or-higher rule as `CreateAppButton`.
  const { allowed: canManageWorkspaceApps } = usePermission('manage_settings');
  const params = useParams<{ sub?: string }>();
  const canEdit = hasEditPermission && (!activeWorkspaceId || canManageWorkspaceApps);

  // While the list is empty its empty state carries the Create button.
  const { data: apps } = useOAuthAppList();
  const listEmpty = apps?.length === 0;

  const canCreate = !params.sub && canEdit && !listEmpty;
  const showActions = !params.sub && canEdit;
  // The registration token stays reachable while the empty state owns Create.
  const actions = showActions && (
    <Flexbox horizontal gap={8}>
      <RegistrationTokenButton />
      {canCreate && <CreateAppButton />}
    </Flexbox>
  );

  return (
    <>
      {showSettingHeader ? (
        <SettingHeader extra={actions} title={t('tab.oauthApps')} />
      ) : (
        actions && (
          <SettingsPageActions
            // Mobile has no shared header slot; keep Create reachable above the list.
            fallback={
              <Flexbox horizontal justify={'flex-end'}>
                {actions}
              </Flexbox>
            }
          >
            {actions}
          </SettingsPageActions>
        )
      )}
      <OAuthApps canEdit={canEdit} />
    </>
  );
};

export default Page;
