'use client';

import NotFound from '@/components/404';
import { resolveAutomationsGate } from '@/features/Automations/gate';
import AutomationsSkeleton from '@/features/Automations/Skeleton';
import { usePermission } from '@/hooks/usePermission';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { TriggerList } from './TriggerList';

/**
 * Unified Triggers settings page, shared by personal (`/settings/triggers`) and
 * workspace (`/:slug/settings/triggers`) settings.
 */
export const Triggers = () => {
  const { allowed: canEdit } = usePermission('edit_own_content');
  const gate = useServerConfigStore((s) =>
    resolveAutomationsGate({
      enableWebhook: serverConfigSelectors.enableWebhook(s),
      serverConfigInit: s.serverConfigInit,
    }),
  );

  if (gate === 'loading') return <AutomationsSkeleton />;
  if (gate === 'notFound') return <NotFound />;

  return <TriggerList canCreate={canEdit} />;
};
