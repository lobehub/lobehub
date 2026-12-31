'use client';

import { Button, Center, Empty, Flexbox, Text } from '@lobehub/ui';
import { PlusIcon, WebhookIcon } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import WebhookPlanUpgrade from '@/business/client/features/WebhookPlanUpgrade';
import AsyncBoundary from '@/components/AsyncBoundary';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import ExecutionReadinessBanner from '@/features/ExecutionTargetPicker/ExecutionReadinessBanner';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { planLimitTitle, useWebhookPlanLimit } from './planLimit';
import PlanLimitNotice from './PlanLimitNotice';
import { useAgentWebhooks } from './useAgentWebhooks';
import { openWebhookFormModal } from './WebhookFormModal';
import WebhookList from './WebhookList';

const PageSkeleton = createSurfaceSkeleton('list');

interface AgentWebhookProps {
  agentId: string;
  /** Read-only member: webhooks stay visible, nothing can be created. */
  disabled?: boolean;
}

/**
 * The agent's webhooks: URLs any outside system can POST to, each call waking the agent with what
 * it sent. The one primary action is creating a webhook; everything about an existing one lives on
 * its row.
 */
const WebhookPage = ({ agentId, disabled }: AgentWebhookProps) => {
  // The `agent` namespace loads lazily; painting before it arrives would show raw keys.
  const { t, ready } = useTranslation('agent');
  const navigate = useWorkspaceAwareNavigate();
  const enabled = useServerConfigStore(serverConfigSelectors.enableWebhook);
  const configLoaded = useServerConfigStore((s) => s.serverConfigLoaded);
  const { addRow, data, error, isLoading, reload, removeRow, replaceRow } =
    useAgentWebhooks(agentId);
  // A failed read holds nothing back: the server still refuses the creation, with the reason.
  const {
    data: planLimit,
    isLoading: planLimitLoading,
    mutate: reloadPlanLimit,
  } = useWebhookPlanLimit();
  const rows = data ?? [];
  // A read-only member creates nothing here, so the plan is not their concern.
  const blocked = disabled ? undefined : planLimit;
  // Until the server config loads, the flag reads as its default, not as the deployment's answer.
  const unavailable = configLoaded && !enabled;

  useEffect(() => {
    if (unavailable) navigate(urlJoin('/agent', agentId, 'profile'), { replace: true });
  }, [agentId, navigate, unavailable]);

  if (unavailable) return null;
  if (!ready) return <PageSkeleton />;

  const create = () =>
    openWebhookFormModal({
      agentId,
      onRefused: () => void reloadPlanLimit(),
      onSaved: (item) => {
        void addRow(item);
        void reloadPlanLimit();
      },
    });
  const remove = (id: string) => {
    void removeRow(id);
    void reloadPlanLimit();
  };

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        left={<AgentBreadcrumb agentId={agentId} />}
        // `relative` anchors the absolutely-centered switcher below.
        style={{ position: 'relative' }}
        right={
          !disabled && rows.length > 0 ? (
            <Button
              disabled={!!blocked}
              icon={PlusIcon}
              size={'small'}
              variant={'primary'}
              onClick={create}
            >
              {t('webhook.create')}
            </Button>
          ) : undefined
        }
        styles={{
          center: AGENT_PROFILE_TABS_CENTER_STYLE,
          left: { minWidth: 0, paddingInlineStart: 8 },
        }}
      >
        <AgentProfileTabs active={'webhook'} agentId={agentId} />
      </NavHeader>
      <Flexbox flex={1} style={{ overflowY: 'auto' }} width={'100%'}>
        <WideScreenContainer>
          <Flexbox gap={16} paddingBlock={16}>
            <Text type={'secondary'}>{t('webhook.desc')}</Text>
            {/* Where runs happen does not matter while the page only offers an upgrade. */}
            {!(blocked && rows.length === 0) && <ExecutionReadinessBanner agentId={agentId} />}
            {blocked && rows.length > 0 && <PlanLimitNotice planLimit={blocked} />}
            <AsyncBoundary
              data={rows.length === 0 && planLimitLoading ? undefined : data}
              error={error}
              errorVariant={'block'}
              isEmpty={rows.length === 0}
              // The first screen of an empty page depends on the plan: create, or upgrade.
              isLoading={isLoading || (rows.length === 0 && planLimitLoading)}
              empty={
                <Center gap={16} paddingBlock={48}>
                  <Empty
                    descriptionProps={{ style: { maxWidth: '48ch' } }}
                    icon={WebhookIcon}
                    title={blocked ? planLimitTitle(t, blocked) : t('webhook.empty.title')}
                    description={
                      blocked
                        ? t(
                            blocked.code === 'plan_unavailable'
                              ? 'webhook.planLimit.unavailableDesc'
                              : 'webhook.planLimit.reachedHint',
                          )
                        : t('webhook.empty.desc')
                    }
                  />
                  {!disabled &&
                    (blocked ? (
                      <WebhookPlanUpgrade code={blocked.code} />
                    ) : (
                      <Button icon={PlusIcon} variant={'primary'} onClick={create}>
                        {t('webhook.create')}
                      </Button>
                    ))}
                </Center>
              }
              loading={
                <WebhookList loading agentId={agentId} onChange={replaceRow} onRemoved={remove} />
              }
              onRetry={() => void reload()}
            >
              <WebhookList
                agentId={agentId}
                dataSource={rows}
                onChange={replaceRow}
                onRemoved={remove}
              />
            </AsyncBoundary>
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};

/** Keyed so nothing opened on one agent's page carries over to another's. */
const AgentWebhook = (props: AgentWebhookProps) => <WebhookPage key={props.agentId} {...props} />;

export default AgentWebhook;
