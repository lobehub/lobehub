'use client';

import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { getDisabledPluginIds } from '@lobechat/types';
import { Icon, Switch } from '@lobehub/ui';
import { KeyRoundIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { usePermission } from '@/hooks/usePermission';
import { useCredsForContext } from '@/hooks/useScopedCreds';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import ItemRow from './ItemRow';
import ToolListGroup from './ToolListGroup';

export const AgentCredentialList = memo(() => {
  const { t } = useTranslation('setting');
  const agentId = useAgentStore((s) => s.activeAgentId);
  const config = useAgentStore(agentSelectors.currentAgentConfig);
  const toolDisabled = getDisabledPluginIds(config?.plugins).includes(CredsIdentifier);
  const update = useAgentStore((s) => s.updateAgentChatConfigById);
  const { allowed: canEdit } = usePermission('edit_own_content');
  const { data, error, isLoading, mutate } = useCredsForContext(!!agentId);
  const [saving, setSaving] = useState(false);
  const disabled = new Set(config?.chatConfig?.disabledCredentialKeys);

  const toggle = async (key: string, enabled: boolean) => {
    if (!agentId || !config || saving || !canEdit) return;

    const next = new Set(disabled);
    if (enabled) next.delete(key);
    else next.add(key);

    setSaving(true);
    try {
      await update(agentId, { disabledCredentialKeys: [...next] });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AsyncBoundary data={data} error={error} isLoading={isLoading} onRetry={mutate}>
      <ToolListGroup
        plain
        activeCount={data?.filter(({ key }) => !disabled.has(key)).length}
        desc={t(toolDisabled ? 'creds.agent.toolDisabled' : 'creds.agent.desc')}
        emptyText={t('creds.agent.empty')}
        title={t('creds.agent.title')}
        total={data?.length}
        rows={(data ?? []).map(({ description, key, name }) => (
          <ItemRow
            description={description || (name && name !== key ? key : undefined)}
            icon={<Icon icon={KeyRoundIcon} />}
            key={key}
            title={name || key}
            actions={
              <Switch
                aria-label={name || key}
                checked={!disabled.has(key)}
                disabled={!canEdit || !config || saving}
                size={'small'}
                onChange={(enabled) => toggle(key, enabled)}
              />
            }
          />
        ))}
      />
    </AsyncBoundary>
  );
});

AgentCredentialList.displayName = 'AgentCredentialList';
