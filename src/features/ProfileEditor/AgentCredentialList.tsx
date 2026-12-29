'use client';

import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { getDisabledPluginIds } from '@lobechat/types';
import { Button, Flexbox, Icon, Switch, Text } from '@lobehub/ui';
import { KeyRoundIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import RowsSketch from '@/components/Skeleton/Sketch/Rows';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useCredsForContext } from '@/hooks/useScopedCreds';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import ItemRow from './ItemRow';
import ToolListGroup from './ToolListGroup';

const AgentCredentialList = memo(() => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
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
    <Flexbox gap={24} paddingBlock={'8px 48px'}>
      <Flexbox gap={4}>
        <Text fontSize={24} weight={600}>
          {t('creds.agent.title')}
        </Text>
        <Text type={'secondary'}>{t('creds.agent.desc')}</Text>
      </Flexbox>
      <AsyncBoundary
        data={data}
        error={error}
        isLoading={isLoading}
        loading={<RowsSketch lead={'square'} rows={3} />}
        onRetry={mutate}
      >
        <Flexbox gap={8}>
          {toolDisabled && <Text type={'secondary'}>{t('creds.agent.toolDisabled')}</Text>}
          <ToolListGroup
            plain
            activeCount={data?.filter(({ key }) => !disabled.has(key)).length}
            emptyText={t('creds.agent.empty')}
            fold={false}
            title={t('creds.agent.group')}
            total={data?.length}
            extra={
              toolDisabled && agentId ? (
                <Button
                  size={'small'}
                  variant={'ghost'}
                  onClick={() => navigate(buildAgentProfileTabPath(agentId, 'tools'))}
                >
                  {t('settingAgent.toolsPage.title')}
                </Button>
              ) : undefined
            }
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
        </Flexbox>
      </AsyncBoundary>
    </Flexbox>
  );
});

AgentCredentialList.displayName = 'AgentCredentialList';

export default AgentCredentialList;
