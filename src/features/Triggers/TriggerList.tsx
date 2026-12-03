'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import { Button, Center, Empty, Flexbox, Icon, Segmented, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon, PlusIcon, ZapIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import urlJoin from 'url-join';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AsyncBoundary from '@/components/AsyncBoundary';
import LiteTable, { type LiteTableColumn } from '@/components/LiteTable';
import AutomationStatus from '@/features/Automations/AutomationStatus';
import { LastDeliveryCell } from '@/features/Automations/cells';
import { isAutomationHealthy } from '@/features/Automations/status';
import { saveDraft } from '@/features/ChatInput/draftStorage';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { densityTokens } from '@/styles/density.stylex';
import { plainTextToEditorDocument } from '@/utils/appendEditorDocument';

import { TriggerRowActions, TriggerSourceCell, TriggerTargetCell } from './TriggerCells';
import { openTriggerCreateModal } from './TriggerCreateModal';
import { TriggerDetailDrawer, type TriggerDrawerTab } from './TriggerDetailDrawer';
import { useTriggers } from './useTriggers';

const styles = stylex.create({
  container: {
    overflow: 'hidden',
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  header: {
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: '24px',
  },
  issueChip: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    paddingBlock: '4px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorWarningBorder,
    borderRadius: '999px',
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorWarning,
    cursor: 'pointer',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorWarningBg },
    backgroundImage: 'none',
  },
  issueChipActive: {
    backgroundColor: cssVar.colorWarningBg,
  },
  toolbar: {
    paddingBlockEnd: '12px',
    paddingInline: '24px',
  },
});

type KindFilter = 'all' | 'generic' | 'mcp_events';

const parseKindParam = (raw: string | null): KindFilter => {
  if (raw === 'event' || raw === 'mcp_events') return 'mcp_events';
  if (raw === 'webhook' || raw === 'generic') return 'generic';
  return 'all';
};

export interface TriggerListProps {
  /** Narrow to one agent (on Agent Profile → Triggers); absent on Global Settings → Triggers. */
  agentId?: string;
  /** Whether the current member can create a new trigger here. */
  canCreate?: boolean;
  /** Hide the top create button when the host header already renders one. */
  hideToolbarCreate?: boolean;
  /** Optional external trigger to open the create modal. */
  onRegisterCreate?: (fn: () => void) => void;
}

/**
 * Unified list of external event triggers (App Events + Custom Webhooks) with kind/issue filtering,
 * unified creation flow, and right-side detail drawer.
 */
export const TriggerList = ({
  agentId,
  canCreate = true,
  hideToolbarCreate = false,
}: TriggerListProps) => {
  const { t } = useTranslation(['setting', 'agent', 'chat']);
  const activeWorkspaceId = useActiveWorkspaceId();
  const navigate = useWorkspaceAwareNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const { addRow, data, error, isLoading, reload, removeRow, replaceRow } = useTriggers(agentId);

  const [kindFilter, setKindFilter] = useState<KindFilter>(() =>
    parseKindParam(searchParams.get('kind')),
  );
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [drawerState, setDrawerState] = useState<{ id: string; tab: TriggerDrawerTab } | null>(
    null,
  );
  const queryId = searchParams.get('id');
  const activeDrawer = useMemo(
    () => drawerState ?? (queryId ? { id: queryId, tab: 'overview' as const } : null),
    [drawerState, queryId],
  );

  const rows = useMemo(() => data ?? [], [data]);
  const issueCount = useMemo(
    () => rows.filter((row) => row.status !== 'paused' && !isAutomationHealthy(row)).length,
    [rows],
  );

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (kindFilter !== 'all' && row.kind !== kindFilter) return false;
        if (issuesOnly && (row.status === 'paused' || isAutomationHealthy(row))) return false;
        return true;
      }),
    [issuesOnly, kindFilter, rows],
  );

  const selectedItem = useMemo(
    () => (activeDrawer ? (rows.find((row) => row.id === activeDrawer.id) ?? null) : null),
    [activeDrawer, rows],
  );

  const openDrawer = (item: InboundWebhookItem, tab: TriggerDrawerTab = 'overview') => {
    setDrawerState({ id: item.id, tab });
  };

  const closeDrawer = () => {
    setDrawerState(null);
    if (searchParams.has('id')) {
      const next = new URLSearchParams(searchParams);
      next.delete('id');
      setSearchParams(next, { replace: true });
    }
  };

  const handleCreate = () =>
    openTriggerCreateModal({
      agentId,
      onCreated: (item) => {
        addRow(item);
      },
      onOpenAgentChat: (targetAgentId, prompt) => {
        if (prompt.trim()) {
          saveDraft(
            messageMapKey({ agentId: targetAgentId, topicId: null }),
            plainTextToEditorDocument(prompt),
          );
        }
        navigate(urlJoin('/agent', targetAgentId));
      },
      onTestSent: (item) => {
        setDrawerState({ id: item.id, tab: 'activity' });
      },
    });

  const isFiltered = kindFilter !== 'all' || issuesOnly;

  const columns: LiteTableColumn<InboundWebhookItem>[] = [
    {
      key: 'trigger',
      listSlot: 'title',
      render: (item) => <TriggerSourceCell item={item} />,
      title: t('triggers.columns.trigger'),
    },
    {
      key: 'status',
      render: (item) => <AutomationStatus item={item} />,
      title: t('triggers.columns.status'),
      width: 170,
    },
    {
      key: 'target',
      render: (item) => <TriggerTargetCell item={item} showAgent={!agentId} />,
      title: t(agentId ? 'triggers.columns.targetAgent' : 'triggers.columns.target'),
      width: 210,
    },
    {
      key: 'lastTriggered',
      render: (item) => <LastDeliveryCell at={item.lastDeliveryAt} />,
      title: t('triggers.columns.lastTriggered'),
      width: 120,
    },
    {
      key: 'actions',
      listSlot: 'extra',
      render: (item) => (
        <TriggerRowActions
          item={item}
          onChange={replaceRow}
          onOpenActivity={(target) => openDrawer(target, 'activity')}
          onRemoved={removeRow}
        />
      ),
      title: '',
      width: 130,
    },
  ];

  const appEventCount = rows.filter((r) => r.kind === 'mcp_events').length;
  const webhookCount = rows.filter((r) => r.kind === 'generic').length;

  return (
    <>
      <div {...stylex.props(styles.container)}>
        <div {...stylex.props(styles.header)}>
          <Text style={{ fontSize: 13 }} type={'secondary'}>
            {t(
              agentId
                ? 'triggers.descAgent'
                : activeWorkspaceId
                  ? 'triggers.descWorkspace'
                  : 'triggers.desc',
            )}
          </Text>
        </div>

        {(rows.length > 0 || (canCreate && !hideToolbarCreate)) && (
          <Flexbox
            horizontal
            align={'center'}
            gap={12}
            justify={'space-between'}
            wrap={'wrap'}
            {...stylex.props(styles.toolbar)}
          >
            <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
              {rows.length > 0 && (
                <Segmented
                  size={'small'}
                  value={kindFilter}
                  options={[
                    {
                      label: (
                        <Flexbox horizontal align={'center'} gap={4}>
                          <span>{t('triggers.filter.all')}</span>
                          <Tag size={'small'}>{rows.length}</Tag>
                        </Flexbox>
                      ),
                      value: 'all',
                    },
                    {
                      label: (
                        <Flexbox horizontal align={'center'} gap={4}>
                          <span>{t('triggers.filter.appEvent')}</span>
                          {appEventCount > 0 && <Tag size={'small'}>{appEventCount}</Tag>}
                        </Flexbox>
                      ),
                      value: 'mcp_events',
                    },
                    {
                      label: (
                        <Flexbox horizontal align={'center'} gap={4}>
                          <span>{t('triggers.filter.webhook')}</span>
                          {webhookCount > 0 && <Tag size={'small'}>{webhookCount}</Tag>}
                        </Flexbox>
                      ),
                      value: 'generic',
                    },
                  ]}
                  onChange={(value) => setKindFilter(value as KindFilter)}
                />
              )}

              {issueCount > 0 && (
                <button
                  aria-pressed={issuesOnly}
                  type={'button'}
                  {...stylex.props(styles.issueChip, issuesOnly && styles.issueChipActive)}
                  onClick={() => setIssuesOnly((prev) => !prev)}
                >
                  <Icon icon={AlertTriangleIcon} size={12} />
                  <span>{t('triggers.filter.issues', { count: issueCount })}</span>
                </button>
              )}
            </Flexbox>

            {canCreate && !hideToolbarCreate && rows.length > 0 && (
              <Button icon={PlusIcon} size={'small'} variant={'primary'} onClick={handleCreate}>
                {t('triggers.actions.create')}
              </Button>
            )}
          </Flexbox>
        )}

        <AsyncBoundary
          data={data}
          error={error}
          errorVariant={'block'}
          isEmpty={filteredRows.length === 0}
          isLoading={isLoading}
          empty={
            isFiltered ? (
              <Center gap={12} height={220} width={'100%'}>
                <Empty
                  description={t('triggers.empty.filteredDesc')}
                  icon={ZapIcon}
                  title={t('triggers.empty.filteredTitle')}
                />
                <Button
                  size={'small'}
                  onClick={() => {
                    setKindFilter('all');
                    setIssuesOnly(false);
                  }}
                >
                  {t('triggers.empty.resetFilter')}
                </Button>
              </Center>
            ) : (
              <Center gap={16} paddingBlock={48} width={'100%'}>
                <Empty
                  description={t('triggers.empty.desc')}
                  descriptionProps={{ style: { maxWidth: '48ch' } }}
                  icon={ZapIcon}
                  title={t('triggers.empty.title')}
                />
                {canCreate && (
                  <Button icon={PlusIcon} variant={'primary'} onClick={handleCreate}>
                    {t('triggers.actions.create')}
                  </Button>
                )}
              </Center>
            )
          }
          loading={
            <LiteTable
              loading
              columns={columns}
              listBreakpoint={800}
              rowKey={(item) => item.id}
              tableLayout={'fixed'}
            />
          }
          onRetry={() => void reload()}
        >
          <Flexbox>
            <LiteTable
              columns={columns}
              dataSource={filteredRows}
              listBreakpoint={800}
              rowKey={(item) => item.id}
              tableLayout={'fixed'}
              onRowClick={(item) => openDrawer(item, 'overview')}
            />
          </Flexbox>
        </AsyncBoundary>
      </div>

      <TriggerDetailDrawer
        defaultTab={activeDrawer?.tab}
        item={selectedItem}
        onChange={replaceRow}
        onClose={closeDrawer}
        onRemoved={removeRow}
      />
    </>
  );
};
