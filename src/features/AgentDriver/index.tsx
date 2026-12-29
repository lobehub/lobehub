'use client';

import { DEFAULT_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MODEL } from '@lobechat/const';
import { CUSTOM_EXTERNAL_AGENT_TYPE, isExternalAgentType } from '@lobechat/heterogeneous-agents';
import { resolveExternalAgentId } from '@lobechat/types';
import { confirmModal, cssVar, Flexbox, Text, toast } from '@lobehub/ui';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AGENT_SHARE_ALLOWED_PROVIDERS } from '@/business/agent-share';
import DriverSwitchExtraNotice from '@/business/client/heteroQuota/DriverSwitchExtraNotice';
import { useAgentShareSupported } from '@/business/client/useAgentShareSupported';
import { ProductLogo } from '@/components/Branding';
import { ICON_SIZE } from '@/const/iconSize';
import { CONNECTABLE_PROVIDERS, getConnectableProvider } from '@/features/ConnectAgent/providers';
import { ExternalAgentIcon } from '@/features/HeterogeneousAgent/clientConfig';
import { useSelectableChatModels } from '@/hooks/useSelectableChatModels';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { settingsSelectors } from '@/store/user/selectors';

import { type ExternalAgentPick, openExternalAgentPicker } from './ExternalAgentPicker';
import {
  type DriverTarget,
  planDriverSwitch,
  planDriverSwitchPromptNote,
  resolveHarnessModel,
  runDriverSwitch,
} from './switchPlan';
import { getTileStyle } from './tileStyle';

const HARNESS = 'lobehub';

interface AgentDriverSelectProps {
  agentId: string;
  /** False when the viewer may not edit this agent. */
  canEdit: boolean;
}

interface DriverTileProps {
  disabled: boolean;
  icon: ReactNode;
  label: string;
  onChoose: () => void;
  selected: boolean;
}

/** One driver as a tile; the chosen one is filled, and one that cannot be picked is dimmed. */
const DriverTile = memo<DriverTileProps>(({ disabled, icon, label, onChoose, selected }) => (
  <Flexbox
    horizontal
    align={'center'}
    aria-checked={selected}
    gap={10}
    role={'radio'}
    style={getTileStyle({ disabled, selected })}
    tabIndex={disabled ? -1 : 0}
    onClick={() => {
      if (!disabled) onChoose();
    }}
    onKeyDown={(event) => {
      if (event.key === 'Enter' && !disabled) onChoose();
    }}
  >
    {icon}
    <Text ellipsis style={{ fontWeight: selected ? 600 : 400 }}>
      {label}
    </Text>
  </Flexbox>
));

DriverTile.displayName = 'DriverTile';

/**
 * Which engine runs this agent: LobeHub Harness, where the model, tools and instruction are
 * all chosen on this agent, a heterogeneous agent CLI (Claude Code, Codex, …) that brings its
 * own runtime, or an external agent — one with its own runtime, identity and memory (OpenClaw,
 * Hermes, or any agent registered on a device). It is one field whose value is the current
 * driver — choosing another asks first, because what can be configured below changes with it.
 *
 * An external agent lives on one device, so choosing one first opens a picker for the device
 * and the agent found on it.
 */
const AgentDriverSelect = memo<AgentDriverSelectProps>(({ agentId, canEdit }) => {
  const { t } = useTranslation('setting');
  const agencyConfig = useAgentStore(
    (s) => agentSelectors.getAgentConfigById(agentId)(s)?.agencyConfig,
  );
  const heterogeneousProvider = agencyConfig?.heterogeneousProvider;
  const isWorkspaceAgent = useAgentStore(agentByIdSelectors.isWorkspaceAgentById(agentId));
  const isPrivateAgent = useAgentStore((s) => s.agentMap[agentId]?.visibility === 'private');
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const defaults = useUserStore(settingsSelectors.defaultAgentConfig);
  const { isShared } = useAgentShareSupported(agentId);
  const enabledChatModels = useSelectableChatModels();

  const harnessName = t('settingAgent.driver.harness');
  const current = heterogeneousProvider?.type ?? HARNESS;

  const switchTo = (target: DriverTarget, name: string) => {
    const promptNote = planDriverSwitchPromptNote({
      currentType: heterogeneousProvider?.type,
      target,
    });

    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      okText: t('settingAgent.driver.switchOk'),
      title: t('settingAgent.driver.switchTitle', { name }),
      content: (
        <Flexbox gap={8}>
          <Text>{t('settingAgent.driver.switchKeepTopics', { name })}</Text>
          {promptNote === 'loses' && (
            <Text type={'warning'}>{t('settingAgent.driver.switchLosesPrompt', { name })}</Text>
          )}
          {promptNote === 'adds' && (
            <Text>{t('settingAgent.driver.switchAddsPrompt', { name })}</Text>
          )}
          {promptNote === 'backHarness' && (
            <Text>{t('settingAgent.driver.switchBackHarness')}</Text>
          )}
          {promptNote === 'backHarnessTools' && (
            <Text>{t('settingAgent.driver.switchBackHarnessTools')}</Text>
          )}
          <DriverSwitchExtraNotice
            agentId={agentId}
            currentType={heterogeneousProvider?.type}
            target={target}
          />
        </Flexbox>
      ),
      onOk: async () => {
        // What the agent is now, kept so a half-finished switch can be undone and per-driver
        // settings can be restored when switching back.
        const before = agentSelectors.getAgentConfigById(agentId)(useAgentStore.getState());
        const currentProvider =
          before?.agencyConfig?.heterogeneousProvider ?? heterogeneousProvider;
        const plan = planDriverSwitch({
          currentlyHeterogeneous: !!currentProvider,
          defaults: resolveHarnessModel({
            allowedProviders: isShared ? AGENT_SHARE_ALLOWED_PROVIDERS : undefined,
            defaults: {
              model: defaults.model ?? DEFAULT_MODEL,
              provider: defaults.provider ?? DEFAULT_PROVIDER,
            },
            enabledChatModels,
            fallback: { model: DEFAULT_MODEL, provider: DEFAULT_PROVIDER },
          }),
          previousProvider: currentProvider ?? undefined,
          savedProviders: before?.agencyConfig?.savedHeterogeneousProviders,
          target,
        });

        const previous = {
          heterogeneousProvider: before?.agencyConfig?.heterogeneousProvider,
          provider: before?.provider,
        };

        const result = await runDriverSwitch({
          agentId,
          plan,
          previous,
          write: updateAgentConfigById,
        });
        if (result === 'switched') toast.success(t('settingAgent.driver.switched', { name }));
        else if (result === 'failed') toast.error(t('settingAgent.driver.switchFailed'));
      },
    });
  };

  const pickExternal = (preferredType: string) =>
    openExternalAgentPicker({
      current: {
        deviceId: agencyConfig?.boundDeviceId,
        externalAgentId: resolveExternalAgentId(heterogeneousProvider ?? undefined),
        type: heterogeneousProvider?.type,
      },
      isPrivateAgent,
      isWorkspaceAgent,
      onConfirm: ({ deviceId, externalAgentId, title, type }: ExternalAgentPick) =>
        switchTo({ deviceId, externalAgentId, kind: 'external', type }, title),
      preferredType,
    });

  const choose = (value: string) => {
    if (value === HARNESS) {
      if (value !== current) switchTo({ kind: 'harness' }, harnessName);
      return;
    }

    // An external agent is picked together with its device — also to move the current one to
    // another device or another agent there.
    if (isExternalAgentType(value)) return pickExternal(value);

    if (value === current) return;
    const provider = getConnectableProvider(value as never);
    if (!provider) return;
    switchTo({ command: provider.command, kind: 'hetero', type: provider.type }, provider.title);
  };

  const grid = (children: ReactNode) => (
    <div
      role={'radiogroup'}
      style={{
        display: 'grid',
        gap: 8,
        gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
      }}
    >
      {children}
    </div>
  );

  const providerTile = (provider: (typeof CONNECTABLE_PROVIDERS)[number]) => (
    <DriverTile
      disabled={!canEdit}
      icon={<provider.brand.Avatar size={20} />}
      key={provider.type}
      label={provider.title}
      selected={provider.type === current}
      onChoose={() => choose(provider.type)}
    />
  );

  const group = (title: string, children: ReactNode) => (
    <Flexbox gap={8}>
      <Text fontSize={12} type={'secondary'}>
        {title}
      </Text>
      {children}
    </Flexbox>
  );

  // Every option is in view, so the choice is a look rather than a lookup.
  return (
    <Flexbox gap={16}>
      {group(
        t('settingAgent.driver.groupHarness'),
        grid(
          <DriverTile
            disabled={!canEdit}
            icon={<ProductLogo size={ICON_SIZE.xl} style={{ flex: 'none' }} />}
            label={harnessName}
            selected={current === HARNESS}
            onChoose={() => choose(HARNESS)}
          />,
        ),
      )}
      {group(
        t('settingAgent.driver.groupCli'),
        grid(
          CONNECTABLE_PROVIDERS.filter((p) => p.kind !== 'external').map((p) => providerTile(p)),
        ),
      )}
      {group(
        t('settingAgent.driver.groupExternal'),
        grid(
          <>
            {CONNECTABLE_PROVIDERS.filter((p) => p.kind === 'external').map((p) => providerTile(p))}
            <DriverTile
              disabled={!canEdit}
              icon={<ExternalAgentIcon.Avatar size={ICON_SIZE.xl} />}
              label={t('settingAgent.driver.externalCustom')}
              selected={current === CUSTOM_EXTERNAL_AGENT_TYPE}
              onChoose={() => choose(CUSTOM_EXTERNAL_AGENT_TYPE)}
            />
          </>,
        ),
      )}
    </Flexbox>
  );
});

AgentDriverSelect.displayName = 'AgentDriverSelect';

export default AgentDriverSelect;
