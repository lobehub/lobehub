'use client';

import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  agentDisplayName,
  type DeviceScope,
  type DeviceVisibility,
  type SidebarAgentItem,
} from '@lobechat/types';
import { Button, Flexbox, Icon, Select, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowRightIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';

import AgentAvatar from '@/components/AgentAvatar';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { PrivateDeviceBlockNotice } from '@/features/DeviceManager/PrivateDeviceBlock';
import { getPrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { mutate } from '@/libs/swr';
import { useAgentStore } from '@/store/agent';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useUserStore } from '@/store/user';
import { authSelectors, userProfileSelectors } from '@/store/user/selectors';

import { resolvePostBindAgentUrl, selectBindableAgents } from './helpers';

const styles = stylex.create({
  label: {
    color: cssVar.colorText,
    fontSize: 13,
    fontWeight: 500,
  },
  optionName: {
    flex: '1',
    fontSize: 13,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  optionRow: {
    alignItems: 'center',
    display: 'flex',
    gap: 8,
    minWidth: 0,
    width: '100%',
  },
});

export interface BindAgentSectionProps {
  deviceEnrollerId?: string;
  deviceId: string;
  deviceName?: string;
  deviceVisibility?: DeviceVisibility;
  /** Agents already bound to this device, excluded from the dropdown. */
  excludeAgentIds?: ReadonlySet<string>;
  /** Hide the field label when the host dialog title already says it. */
  hideLabel?: boolean;
  /** Runs after the binding persists, right before navigating to the agent. */
  onBound?: (agent: SidebarAgentItem, destinationUrl: string) => void;
  onLeave?: () => void;
  scope: DeviceScope;
}

export const BindAgentSection = ({
  deviceEnrollerId,
  deviceId,
  deviceName,
  deviceVisibility,
  excludeAgentIds,
  hideLabel = false,
  onBound,
  onLeave,
  scope,
}: BindAgentSectionProps) => {
  const { t } = useTranslation(['setting', 'chat', 'common']);
  const navigate = useWorkspaceAwareNavigate();
  const selectId = useId();
  const isLogin = useUserStore(authSelectors.isLogin);
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const [publishedVisibility, setPublishedVisibility] = useState<DeviceVisibility>();
  const effectiveDeviceVisibility = publishedVisibility ?? deviceVisibility;

  const useFetchAgentList = useHomeStore((s) => s.useFetchAgentList);
  useFetchAgentList(isLogin);
  const isAgentListInit = useHomeStore(homeAgentListSelectors.isAgentListInit);
  const allAgents = useHomeStore(useShallow(homeAgentListSelectors.allAgents));

  const candidates = useMemo(
    () => selectBindableAgents(allAgents, excludeAgentIds),
    [allAgents, excludeAgentIds],
  );

  const [pickedAgentId, setPickedAgentId] = useState<string>();
  const [binding, setBinding] = useState(false);

  const effectiveAgentId = useMemo(() => {
    if (pickedAgentId && candidates.some((item) => item.id === pickedAgentId)) {
      return pickedAgentId;
    }
    return candidates[0]?.id;
  }, [candidates, pickedAgentId]);

  const selectedAgent = useMemo(
    () => candidates.find((item) => item.id === effectiveAgentId),
    [candidates, effectiveAgentId],
  );

  // Hydrate the chosen agent's config without mutating `activeAgentId`, so
  // `useSelectExecutionTarget` and workspace policy checks have its real row.
  const useHydrateAgentConfig = useAgentStore((s) => s.useHydrateAgentConfig);
  const {
    error: hydrateError,
    isLoading: isAgentHydrating,
    mutate: retryHydrateAgent,
  } = useHydrateAgentConfig(isLogin, effectiveAgentId ?? '');
  const hydratedAgent = useAgentStore((s) =>
    effectiveAgentId ? s.agentMap[effectiveAgentId] : undefined,
  );

  const isWorkspaceScope = scope === 'workspace';
  const { canManageAgent, isAccessLoading } = useAgentManagementAccess(effectiveAgentId);
  const bindsWorkspaceDefault =
    isWorkspaceScope && canManageAgent && selectedAgent?.visibility !== 'private';
  const selectExecutionTarget = useSelectExecutionTarget(effectiveAgentId ?? '', {
    scope: bindsWorkspaceDefault ? 'workspace' : undefined,
  });

  const hydrateFailed =
    !!effectiveAgentId && !isAgentHydrating && (!!hydrateError || !hydratedAgent);

  const selectionPolicy = hydratedAgent?.agencyConfig?.executionTargetSelectionPolicy;
  const privateBlock =
    isWorkspaceScope && effectiveDeviceVisibility === 'private' && selectedAgent
      ? getPrivateDeviceBlock({
          canManageAgent,
          isWorkspaceAgent: true,
          selectionPolicy,
          visibility: selectedAgent.visibility === 'private' ? 'private' : 'public',
        })
      : undefined;

  const fixedMemberBlocked =
    isWorkspaceScope &&
    selectedAgent?.visibility !== 'private' &&
    !canManageAgent &&
    selectionPolicy === 'fixed';

  const blockReason = fixedMemberBlocked ? t('settingAgent.envPage.fixedNotice') : undefined;

  const options = useMemo(
    () =>
      candidates.map((item) => {
        const displayName = agentDisplayName(item, t('chat:untitledAgent'));
        const heteroLabel = item.heterogeneousType
          ? (HETEROGENEOUS_TYPE_LABELS[
              item.heterogeneousType as keyof typeof HETEROGENEOUS_TYPE_LABELS
            ] ?? item.heterogeneousType)
          : undefined;

        return {
          label: (
            <span {...stylex.props(styles.optionRow)}>
              <AgentAvatar
                agentId={item.id}
                avatar={typeof item.avatar === 'string' ? item.avatar : undefined}
                background={item.backgroundColor ?? undefined}
                name={displayName}
                size={20}
              />
              <span {...stylex.props(styles.optionName)}>{displayName}</span>
              {isWorkspaceScope && item.visibility === 'private' && <PrivateLockIcon />}
              {heteroLabel && (
                <Tag size={'small'} style={{ flex: 'none' }}>
                  {heteroLabel}
                </Tag>
              )}
            </span>
          ),
          title: displayName,
          value: item.id,
        };
      }),
    [candidates, isWorkspaceScope, t],
  );

  const canBind =
    !!selectedAgent &&
    !!hydratedAgent &&
    !hydrateFailed &&
    !binding &&
    !isAgentHydrating &&
    !isAccessLoading &&
    !privateBlock &&
    !blockReason;

  const handleBind = async () => {
    if (!selectedAgent || !canBind) return;
    setBinding(true);
    try {
      const saved = await selectExecutionTarget('device', deviceId);
      if (!saved) return;

      void mutate(['device/activity', deviceId]);
      const agentName = agentDisplayName(selectedAgent, t('chat:untitledAgent'));
      toast.success(t('devices.bindAgent.success', { name: agentName }));
      const destinationUrl = resolvePostBindAgentUrl(selectedAgent);
      onBound?.(selectedAgent, destinationUrl);
      navigate(destinationUrl);
    } finally {
      setBinding(false);
    }
  };

  if (isAgentListInit && candidates.length === 0) {
    return (
      <Text fontSize={12} type={'secondary'}>
        {t('devices.bindAgent.empty')}
      </Text>
    );
  }

  return (
    <Flexbox gap={8}>
      {!hideLabel && (
        <label htmlFor={selectId} {...stylex.props(styles.label)}>
          {t('devices.bindAgent.label')}
        </label>
      )}
      <Flexbox horizontal align={'center'} gap={8}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Select
            showSearch
            aria-label={t('devices.bindAgent.label')}
            disabled={!isAgentListInit || binding}
            id={selectId}
            options={options}
            placeholder={t('devices.bindAgent.placeholder')}
            value={effectiveAgentId}
            onChange={(next) => setPickedAgentId(next as string)}
          />
        </div>
        <Button
          disabled={!canBind}
          icon={<Icon icon={ArrowRightIcon} />}
          iconPosition={'end'}
          loading={binding}
          style={{ flex: 'none' }}
          variant={'primary'}
          onClick={() => void handleBind()}
        >
          {t(
            selectedAgent?.heterogeneousType
              ? 'devices.bindAgent.submitConfigure'
              : 'devices.bindAgent.submit',
          )}
        </Button>
      </Flexbox>
      {hydrateFailed ? (
        <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
          <Text fontSize={12} type={'danger'}>
            {t('common:saveAgentConfigFail')}
          </Text>
          <Button size={'small'} variant={'text'} onClick={() => void retryHydrateAgent()}>
            {t('common:retry')}
          </Button>
        </Flexbox>
      ) : privateBlock && selectedAgent ? (
        <PrivateDeviceBlockNotice
          agentId={selectedAgent.id}
          agentName={agentDisplayName(selectedAgent, t('chat:untitledAgent'))}
          block={privateBlock}
          deviceId={deviceId}
          deviceName={deviceName || deviceId}
          isEnroller={!!currentUserId && deviceEnrollerId === currentUserId}
          variant={'alert'}
          onLeave={onLeave}
          onPublished={() => setPublishedVisibility('public')}
        />
      ) : blockReason ? (
        <Text fontSize={12} type={'warning'}>
          {blockReason}
        </Text>
      ) : selectedAgent?.heterogeneousType ? (
        <Text fontSize={12} type={'secondary'}>
          {t('devices.bindAgent.heteroHint')}
        </Text>
      ) : null}
    </Flexbox>
  );
};
