'use client';

import { agentHarnessMode } from '@lobechat/const/harness';
import {
  CLAUDE_CODE_ENTRYPOINT,
  CLAUDE_CODE_ENTRYPOINT_ENV,
  HETEROGENEOUS_TYPE_LABELS,
  resolveClaudeCodeEntrypoint,
  usesHeterogeneousAgentSystemRole,
} from '@lobechat/heterogeneous-agents';
import type { AgentHarnessMode } from '@lobechat/types';
import { Alert, Button, Flexbox, Select, Switch, Text, toast } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import { ChevronDown } from 'lucide-react';
import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AGENT_SHARE_ALLOWED_PROVIDERS } from '@/business/agent-share';
import HeteroEngineCodingPlan from '@/business/client/heteroQuota/HeteroEngineCodingPlan';
import HeteroEngineCodingPlanDevice from '@/business/client/heteroQuota/HeteroEngineCodingPlanDevice';
import HeteroEngineCodingPlanFooter from '@/business/client/heteroQuota/HeteroEngineCodingPlanFooter';
import { useAgentShareSupported } from '@/business/client/useAgentShareSupported';
import { ModelIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { FORM_STYLE } from '@/const/layoutTokens';
import AgentDriverSelect from '@/features/AgentDriver';
import { useHeteroAuthRows } from '@/features/HeterogeneousAgent/AuthMode';
import HeteroDefaultSelection, {
  useHasHeteroDefaultSelection,
} from '@/features/HeterogeneousAgent/DefaultSelection';
import HeteroRuntimeRows, {
  useHeteroRuntimeConfig,
} from '@/features/HeterogeneousAgent/RuntimeConfig';
import ModelSelect from '@/features/ModelSelect';
import ReasoningEffortSelect, {
  useHasReasoningEffortSelect,
} from '@/features/ModelSelect/ReasoningEffortSelect';
import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import { useHarnessSettings } from '@/hooks/useHarnessSettings';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

/** Listed in this order: from the previous engine to the new one. */
const HARNESS_MODES = {
  'always-old': 'settingAgent.newTopicHarness.mode.alwaysOld',
  'new-topics': 'settingAgent.newTopicHarness.mode.newTopics',
  'always-new': 'settingAgent.newTopicHarness.mode.alwaysNew',
} as const satisfies Record<AgentHarnessMode, string>;

const EngineEditor = memo(() => {
  const { t } = useTranslation(['setting', 'agent']);
  const form = useForm();
  const { allowed: canEdit, reason: editDeniedReason } = usePermission('edit_own_content');
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const config = useAgentStore(agentSelectors.getAgentConfigById(agentId), isEqual);
  const { isShared } = useAgentShareSupported(agentId);
  const shareModelExempt = useAgentStore(
    agentByIdSelectors.isAgentShareModelRestrictionExemptById(agentId),
  );
  const chatModels = useEnabledChatModels();
  const enabledList =
    isShared && AGENT_SHARE_ALLOWED_PROVIDERS && !shareModelExempt
      ? chatModels.filter((provider) => AGENT_SHARE_ALLOWED_PROVIDERS?.includes(provider.id))
      : undefined;
  const selectedModel = useAiInfraStore(
    aiModelSelectors.getEnabledModelById(config?.model ?? '', config?.provider ?? ''),
  );
  const hasReasoningEffortSelect = useHasReasoningEffortSelect(config?.model, config?.provider);
  const isWorkspaceAgent = useAgentStore(agentByIdSelectors.isWorkspaceAgentById(agentId));
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const offersHarness = useHarnessSettings(agentId);
  // Whoever just turned the new engine off can still change their mind.
  const [changedHarnessOf, setChangedHarnessOf] = useState<string>();
  const showHarness = offersHarness || changedHarnessOf === agentId;
  const hasGoEngine = useServerConfigStore(serverConfigSelectors.hasGoEngine);
  const [savingHarness, setSavingHarness] = useState(false);
  const setAgentHarness = useAgentStore((s) => s.setAgentHarness);
  const harnessMode = agentHarnessMode(config?.chatConfig);
  const saveHarness = async (mode: AgentHarnessMode) => {
    if (!canEdit || savingHarness || mode === harnessMode) return;
    setSavingHarness(true);
    try {
      await setAgentHarness(agentId, mode);
      setChangedHarnessOf(agentId);
    } catch {
      toast.error(t('operationFailed', { ns: 'common' }));
    } finally {
      setSavingHarness(false);
    }
  };
  const isHeterogeneous = useAgentStore(agentSelectors.isCurrentAgentHeterogeneous);
  const heterogeneousProvider = config?.agencyConfig?.heterogeneousProvider;
  const driverName = heterogeneousProvider
    ? HETEROGENEOUS_TYPE_LABELS[heterogeneousProvider.type]
    : t('settingAgent.driver.harness');
  // What is configured below depends on the driver above, so the section is named after it.
  const configTitle = t('settingAgent.engine.configTitle', { name: driverName });

  const harnessRow = showHarness && !isHeterogeneous && (
    <Flexbox horizontal align={'center'} gap={16} wrap={'wrap'}>
      {/* The select goes below the text where both do not fit on a line. */}
      <Flexbox flex={'1 1 260px'} gap={4}>
        <Text weight={500}>{t('settingAgent.newTopicHarness.mode.label')}</Text>
        <Text type={'secondary'}>
          {t(
            harnessMode
              ? `${HARNESS_MODES[harnessMode]}Desc`
              : 'settingAgent.newTopicHarness.mode.unsetDesc',
          )}
        </Text>
        {!hasGoEngine && (
          <Text type={'secondary'}>{t('settingAgent.newTopicHarness.notDeployed')}</Text>
        )}
      </Flexbox>
      <Select
        aria-label={t('settingAgent.newTopicHarness.mode.label')}
        disabled={!canEdit || savingHarness}
        loading={savingHarness}
        placeholder={t('settingAgent.newTopicHarness.mode.unset')}
        style={{ maxWidth: '100%', width: 260 }}
        value={harnessMode ?? null}
        options={Object.entries(HARNESS_MODES).map(([value, label]) => ({
          label: t(label),
          value,
        }))}
        onChange={(mode) => void saveHarness(mode as AgentHarnessMode)}
      />
    </Flexbox>
  );

  const authRows = useHeteroAuthRows(agentId, canEdit);
  const hasHeteroDefaults = useHasHeteroDefaultSelection(agentId);
  const runtimeConfig = useHeteroRuntimeConfig(agentId);
  const [savingLaunchSource, setSavingLaunchSource] = useState(false);
  const showLaunchSource = heterogeneousProvider?.type === 'claude-code';

  // Whether Claude Code reports LobeHub as its launcher is a trait of the engine, not of the
  // machine it runs on, so it sits with the engine's other rows.
  const updateLaunchSource = async (enabled: boolean) => {
    if (!canEdit || savingLaunchSource || heterogeneousProvider?.type !== 'claude-code') return;

    try {
      setSavingLaunchSource(true);
      await updateAgentConfigById(agentId, {
        agencyConfig: {
          heterogeneousProvider: {
            ...heterogeneousProvider,
            env: {
              ...heterogeneousProvider.env,
              [CLAUDE_CODE_ENTRYPOINT_ENV]: enabled ? CLAUDE_CODE_ENTRYPOINT : '',
            },
          },
        },
      });
    } finally {
      setSavingLaunchSource(false);
    }
  };

  const advancedRows: Extract<FormGroupItem['children'], unknown[]> = [
    ...(hasHeteroDefaults
      ? [
          {
            children: (
              <HeteroDefaultSelection
                agentId={agentId}
                canEdit={canEdit}
                readOnlyReason={editDeniedReason}
              />
            ),
            desc: t('settingAgent.heteroDefaults.desc'),
            label: t('settingAgent.heteroDefaults.title'),
            layout: 'horizontal' as const,
            minWidth: undefined,
          },
        ]
      : []),
    ...(showLaunchSource
      ? [
          {
            children: (
              <Switch
                aria-label={t('heterogeneousStatus.entrypoint.label')}
                disabled={!canEdit}
                loading={savingLaunchSource}
                checked={Boolean(
                  resolveClaudeCodeEntrypoint(
                    heterogeneousProvider?.env?.[CLAUDE_CODE_ENTRYPOINT_ENV],
                  ),
                )}
                onChange={(enabled) => void updateLaunchSource(enabled)}
              />
            ),
            desc: t('heterogeneousStatus.entrypoint.description', {
              name: CLAUDE_CODE_ENTRYPOINT,
            }),
            label: t('heterogeneousStatus.entrypoint.label'),
            layout: 'horizontal' as const,
            minWidth: undefined,
          },
        ]
      : []),
  ];

  const showInlineCodingPlan = isHeterogeneous && !!heterogeneousProvider && authRows.length > 0;
  const hasPrimaryGroup = authRows.length > 0;
  const hasOtherAdvancedRows = advancedRows.length > 0 || !!runtimeConfig;

  const heteroGroups: FormGroupItem[] = [
    ...(hasPrimaryGroup
      ? [
          {
            children: (
              <>
                {authRows.map((row, index) => (
                  <React.Fragment key={index}>
                    <Form.Field divider={index > 0} {...row} />
                    {index === 0 && showInlineCodingPlan && (
                      <HeteroEngineCodingPlan
                        agentId={agentId}
                        canEdit={canEdit}
                        providerType={heterogeneousProvider.type}
                      />
                    )}
                  </React.Fragment>
                ))}
              </>
            ),
            collapsible: false,
            key: 'primary',
            title: configTitle,
          } satisfies FormGroupItem,
        ]
      : []),
    // Power-user runtime knobs (bound cloud device, default model/reasoning, launch source,
    // config directory, env vars) fold away by default so day-to-day Coding Plan switching stays
    // uncluttered.
    ...(hasOtherAdvancedRows
      ? [
          {
            children: (
              <>
                {showInlineCodingPlan && (
                  <HeteroEngineCodingPlanDevice
                    agentId={agentId}
                    canEdit={canEdit}
                    dividerAfter={hasOtherAdvancedRows}
                    providerType={heterogeneousProvider.type}
                  />
                )}
                {advancedRows.map((row, index) => (
                  <Form.Field divider={index > 0} key={index} {...row} />
                ))}
                {runtimeConfig && (
                  <HeteroRuntimeRows
                    agentId={agentId}
                    canEdit={canEdit}
                    config={runtimeConfig}
                    divider={advancedRows.length > 0}
                    key={`${agentId}:${runtimeConfig.provider.type}`}
                  />
                )}
              </>
            ),
            collapsible: true,
            defaultActive: false,
            key: `advanced-${agentId}-${heterogeneousProvider?.type ?? ''}`,
            title: hasPrimaryGroup ? t('settingAgent.engine.advancedTitle') : configTitle,
          } satisfies FormGroupItem,
        ]
      : []),
  ];

  // Same Form shape as the built-in model rows below, so both drivers read alike.
  const heteroDefaultsForm = (
    <Form
      collapsible={false}
      form={form}
      items={heteroGroups}
      itemsType={'group'}
      variant={'filled'}
      {...FORM_STYLE}
    />
  );

  // A workspace agent's list also says when the saved model is retired or above the tier
  // the workspace allows, so it keeps the full select.
  const modelPicker = isWorkspaceAgent ? (
    <ModelSelect
      disabled={!canEdit}
      style={{ maxWidth: '100%', width: 280 }}
      value={config?.model ? { model: config.model, provider: config.provider } : undefined}
      onChange={(value) => {
        if (canEdit) void updateAgentConfigById(agentId, value);
      }}
    />
  ) : (
    <ModelSwitchPanel
      enabledList={enabledList}
      model={config?.model}
      open={canEdit ? undefined : false}
      openOnHover={false}
      placement={'bottomRight'}
      provider={config?.provider}
      notice={
        enabledList && (
          <Alert
            showIcon
            title={t('share.settings.modelRestriction.title', { ns: 'agent' })}
            type={'info'}
            description={t('share.settings.modelRestriction.description', {
              ns: 'agent',
            })}
          />
        )
      }
      onModelChange={async (value) => {
        if (canEdit) await updateAgentConfigById(agentId, value);
      }}
    >
      <Button disabled={!canEdit}>
        <ModelIcon model={config?.model} size={ICON_SIZE.xl} />
        {selectedModel?.displayName || config?.model}
        <ChevronDown size="1em" />
      </Button>
    </ModelSwitchPanel>
  );

  const modelForm = (
    <Form
      collapsible={false}
      form={form}
      itemsType={'group'}
      variant={'filled'}
      items={[
        {
          children: isHeterogeneous
            ? []
            : [
                {
                  children: modelPicker,
                  desc: t('settingAgent.model.desc'),
                  label: t('settingAgent.model.title'),
                  layout: 'horizontal' as const,
                  minWidth: undefined,
                },
                // A model without levels says so: a missing row reads as a missing setting.
                ...(config?.model && config.provider && (hasReasoningEffortSelect || selectedModel)
                  ? [
                      {
                        children: hasReasoningEffortSelect ? (
                          <ReasoningEffortSelect
                            disabled={!canEdit}
                            model={config.model}
                            provider={config.provider}
                          />
                        ) : (
                          <Text type={'secondary'}>{t('settingAgent.reasoning.unsupported')}</Text>
                        ),
                        // The value is the viewer's own default for this model, which a shared
                        // agent's page has to spell out.
                        desc: t(
                          isWorkspaceAgent && hasReasoningEffortSelect
                            ? 'settingAgent.reasoning.descWorkspace'
                            : 'settingAgent.reasoning.desc',
                        ),
                        label: t('settingAgent.reasoning.title'),
                        layout: 'horizontal' as const,
                        minWidth: undefined,
                      },
                    ]
                  : []),
              ],
          title: configTitle,
        } satisfies FormGroupItem,
      ]}
      {...FORM_STYLE}
    />
  );

  return (
    <Flexbox gap={32} paddingBlock={'8px 48px'}>
      <Flexbox gap={4}>
        <Text fontSize={24} weight={600}>
          {t('settingAgent.engine.title')}
        </Text>
        {/* The page heading introduces the driver, the one big choice here: it says what the
            current one means for you, and every option is laid out right below. */}
        <Text type={'secondary'}>
          {t(
            !heterogeneousProvider
              ? 'settingAgent.driver.brings.harness'
              : usesHeterogeneousAgentSystemRole(heterogeneousProvider.type)
                ? 'settingAgent.driver.brings.heteroInstruction'
                : 'settingAgent.driver.brings.hetero',
          )}
        </Text>
      </Flexbox>
      <Flexbox gap={16}>
        <AgentDriverSelect agentId={agentId} canEdit={canEdit} />
        {harnessRow}
      </Flexbox>
      {isHeterogeneous ? (heteroGroups.length > 0 ? heteroDefaultsForm : null) : modelForm}
      {!showInlineCodingPlan && (
        <HeteroEngineCodingPlanFooter
          agentId={agentId}
          canEdit={canEdit}
          providerType={heterogeneousProvider?.type}
        />
      )}
    </Flexbox>
  );
});

EngineEditor.displayName = 'EngineEditor';

export default EngineEditor;
