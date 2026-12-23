'use client';

import {
  CLAUDE_CODE_ENTRYPOINT,
  CLAUDE_CODE_ENTRYPOINT_ENV,
  HETEROGENEOUS_TYPE_LABELS,
  resolveClaudeCodeEntrypoint,
  usesHeterogeneousAgentSystemRole,
} from '@lobechat/heterogeneous-agents';
import type { LobeAgentChatConfig } from '@lobechat/types';
import { Alert, Button, Flexbox, Switch, Text, toast } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import { ChevronDown } from 'lucide-react';
import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AGENT_SHARE_ALLOWED_PROVIDERS } from '@/business/agent-share';
import { useAgentShareSupported } from '@/business/client/useAgentShareSupported';
import { ModelIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { FORM_STYLE } from '@/const/layoutTokens';
import AgentDriverSelect from '@/features/AgentDriver';
import { useHeteroAuthRows } from '@/features/HeterogeneousAgent/AuthMode';
import HeteroDefaultSelection, {
  useHasHeteroDefaultSelection,
} from '@/features/HeterogeneousAgent/DefaultSelection';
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

import { WorkspaceAgentModelPolicy } from '../ProfileEditor/WorkspaceAgentModelPolicy';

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
  const showHarness = useHarnessSettings(agentId);
  const [savingHarness, setSavingHarness] = useState<'newTopicHarness' | 'enableCodeMode'>();
  const saveHarness = async (
    chatConfig: Pick<LobeAgentChatConfig, 'newTopicHarness' | 'enableCodeMode'>,
  ) => {
    if (!canEdit || savingHarness) return;
    setSavingHarness(chatConfig.newTopicHarness ? 'newTopicHarness' : 'enableCodeMode');
    try {
      await updateAgentConfigById(
        agentId,
        { chatConfig },
        { rethrow: true, showErrorMessage: false },
      );
    } catch {
      toast.error(t('operationFailed', { ns: 'common' }));
    } finally {
      setSavingHarness(undefined);
    }
  };
  const isHeterogeneous = useAgentStore(agentSelectors.isCurrentAgentHeterogeneous);
  const heterogeneousProvider = config?.agencyConfig?.heterogeneousProvider;
  const driverName = heterogeneousProvider
    ? HETEROGENEOUS_TYPE_LABELS[heterogeneousProvider.type]
    : t('settingAgent.driver.harness');
  // What is configured below depends on the driver above, so the section is named after it.
  const configTitle = t('settingAgent.engine.configTitle', { name: driverName });

  const harnessRows = showHarness && (
    <>
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
        <Flexbox gap={4}>
          <Text weight={500}>{t('settingAgent.newTopicHarness.title')}</Text>
          <Text type={'secondary'}>{t('settingAgent.newTopicHarness.desc')}</Text>
        </Flexbox>
        <Switch
          aria-label={t('settingAgent.newTopicHarness.title')}
          checked={config?.chatConfig?.newTopicHarness === 'go-v1'}
          disabled={!canEdit || !!savingHarness}
          loading={savingHarness === 'newTopicHarness'}
          onChange={(checked) => saveHarness({ newTopicHarness: checked ? 'go-v1' : 'legacy' })}
        />
      </Flexbox>
      {!isHeterogeneous && (
        <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
          <Flexbox gap={4}>
            <Text weight={500}>{t('settingAgent.codeMode.title')}</Text>
            <Text type={'secondary'}>{t('settingAgent.codeMode.desc')}</Text>
          </Flexbox>
          <Switch
            aria-label={t('settingAgent.codeMode.title')}
            checked={config?.chatConfig?.enableCodeMode === true}
            disabled={!canEdit || !!savingHarness}
            loading={savingHarness === 'enableCodeMode'}
            onChange={(checked) => saveHarness({ enableCodeMode: checked })}
          />
        </Flexbox>
      )}
    </>
  );

  const authRows = useHeteroAuthRows(agentId, canEdit);
  const hasHeteroDefaults = useHasHeteroDefaultSelection(agentId);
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

  // Same Form shape as the built-in model rows below, so both drivers read alike.
  const heteroDefaultsForm = (
    <Form
      collapsible={false}
      form={form}
      itemsType={'group'}
      variant={'filled'}
      items={[
        {
          children: [
            ...authRows,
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
          ],
          title: configTitle,
        } satisfies FormGroupItem,
      ]}
      {...FORM_STYLE}
    />
  );

  const configHeading = (
    <Text fontSize={16} style={{ marginBlockStart: 8 }} weight={600}>
      {configTitle}
    </Text>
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
                  children: (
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
                  ),
                  desc: t('settingAgent.model.desc'),
                  label: t('settingAgent.model.title'),
                  layout: 'horizontal' as const,
                  minWidth: undefined,
                },
                ...(config?.model && config.provider && hasReasoningEffortSelect
                  ? [
                      {
                        children: (
                          <ReasoningEffortSelect
                            disabled={!canEdit}
                            model={config.model}
                            provider={config.provider}
                          />
                        ),
                        desc: t('settingAgent.reasoning.desc'),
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
        {harnessRows}
      </Flexbox>
      {isHeterogeneous ? (
        authRows.length > 0 || hasHeteroDefaults || showLaunchSource ? (
          heteroDefaultsForm
        ) : null
      ) : isWorkspaceAgent ? (
        <>
          {configHeading}
          <Flexbox horizontal gap={8} wrap={'wrap'}>
            <WorkspaceAgentModelPolicy agentId={agentId} />
          </Flexbox>
        </>
      ) : (
        modelForm
      )}
    </Flexbox>
  );
});

EngineEditor.displayName = 'EngineEditor';

export default EngineEditor;
