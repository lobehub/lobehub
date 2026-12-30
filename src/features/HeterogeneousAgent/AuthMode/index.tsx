'use client';

import type { HeterogeneousAuthMode } from '@lobechat/types';
import { Button, Flexbox, Segmented, Select, Text, TooltipGroup } from '@lobehub/ui';
import type { FormGroupItem } from '@lobehub/ui/form';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useHeteroCodingPlanAuth } from '@/business/client/heteroQuota/useHeteroCodingPlanAuth';
import { ProviderItemRender } from '@/components/ModelSelect';
import { useCodexLoginControl } from '@/features/CodexHostedLogin/useCodexLoginControl';
import {
  buildServerDefaultModelOptions,
  MODEL_PICKER_STYLE,
  modelPickerStyles,
} from '@/features/HeterogeneousAgent/modelPicker';
import ModelSelect from '@/features/ModelSelect';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAiInfraStore } from '@/store/aiInfra';

import { useHeteroAuthMode } from './useHeteroAuthMode';

const SERVER_DEFAULT_VALUE = 'server-default';
const PROVIDER_VALUE_PREFIX = 'provider:';

type FormRows = Extract<FormGroupItem['children'], unknown[]>;

type AuthSegmentValue = HeterogeneousAuthMode | 'coding-plan';

/**
 * The settings rows for how a CLI agent signs in: the Subscription / API
 * switch (or Coding Plan / Own Subscription / API when the account has an
 * active Coding Plan for this engine), then the login Codex uses in the cloud,
 * or the provider and models API auth uses. Empty for agents that only have
 * their own login.
 */
export const useHeteroAuthRows = (agentId: string, canEdit: boolean): FormRows => {
  const { t } = useTranslation(['setting', 'chat']);
  const navigate = useWorkspaceAwareNavigate();
  const builtinAiModelList = useAiInfraStore((s) => s.builtinAiModelList);
  const auth = useHeteroAuthMode(agentId, canEdit);
  const { authMode, boundProvider } = auth;
  const codingPlanAuth = useHeteroCodingPlanAuth({
    agentId,
    canEdit,
    isLocalDesktop: auth.isLocalDesktop,
    providerType: auth.type,
  });
  const codexLogin = useCodexLoginControl(
    auth.type === 'codex' &&
      authMode === 'subscription' &&
      !(codingPlanAuth.active && codingPlanAuth.codingPlanSelected),
  );

  if (!auth.supported) return [];

  const row = (label: string, children: ReactNode, desc?: ReactNode): FormRows[number] => ({
    children,
    desc,
    label,
    layout: 'horizontal' as const,
    minWidth: undefined,
  });

  const retryButton = (
    <Button size={'small'} onClick={auth.retry}>
      {t('heterogeneousStatus.apiMode.serverDefault.retry')}
    </Button>
  );

  const segmentValue: AuthSegmentValue =
    authMode === 'api'
      ? 'api'
      : codingPlanAuth.active && codingPlanAuth.codingPlanSelected
        ? 'coding-plan'
        : 'subscription';

  const segmentOptions = codingPlanAuth.active
    ? [
        {
          label: codingPlanAuth.codingPlanLabel ?? 'Coding Plan',
          value: 'coding-plan' as const,
        },
        {
          label: codingPlanAuth.ownSubscriptionLabel ?? t('heterogeneousStatus.auth.subscription'),
          value: 'subscription' as const,
        },
        {
          disabled: !auth.apiAvailable && authMode !== 'api',
          label: t('heterogeneousStatus.auth.api'),
          value: 'api' as const,
        },
      ]
    : [
        { label: t('heterogeneousStatus.auth.subscription'), value: 'subscription' as const },
        {
          disabled: !auth.apiAvailable && authMode !== 'api',
          label: t('heterogeneousStatus.auth.api'),
          value: 'api' as const,
        },
      ];

  const handleSegmentChange = async (value: AuthSegmentValue) => {
    if (value === 'api') {
      await auth.setAuthMode('api');
      return;
    }
    if (authMode !== 'subscription') {
      await auth.setAuthMode('subscription');
    }
    if (codingPlanAuth.active) {
      if (value === 'coding-plan') {
        await codingPlanAuth.selectCodingPlan();
      } else {
        await codingPlanAuth.selectOwnSubscription();
      }
    }
  };

  const authDesc =
    codingPlanAuth.active && authMode !== 'api' && codingPlanAuth.description
      ? codingPlanAuth.description
      : (auth.apiUnavailableReason ??
        t(
          auth.serverDefaultLoading && !auth.apiAvailable
            ? 'heterogeneousStatus.apiMode.serverDefault.checking'
            : 'heterogeneousStatus.auth.desc',
        ));

  const rows: FormRows = [
    row(
      t('heterogeneousStatus.auth.label'),
      <Flexbox horizontal align={'center'} gap={8}>
        {auth.retryable && !auth.apiAvailable && retryButton}
        <Segmented<AuthSegmentValue>
          disabled={!canEdit || Boolean(codingPlanAuth.pending)}
          options={segmentOptions}
          value={segmentValue}
          onChange={(value) => void handleSegmentChange(value)}
        />
      </Flexbox>,
      authDesc,
    ),
  ];

  // The login belongs to the viewer, not to the agent, so `canEdit` does not apply to it.
  if (codexLogin)
    rows.push(
      row(
        t('codexLogin.setting.title', { ns: 'chat' }),
        <Flexbox horizontal gap={8}>
          {codexLogin.actions}
        </Flexbox>,
        codexLogin.description,
      ),
    );

  // Off this desktop the binding is not used, and cannot be checked either.
  if (authMode !== 'api' || !auth.isLocalDesktop) return rows;

  rows.push(
    row(
      t('heterogeneousStatus.apiMode.provider'),
      <TooltipGroup>
        <Select
          popupMatchSelectWidth
          className={modelPickerStyles.picker}
          disabled={!canEdit}
          placeholder={t('heterogeneousStatus.apiMode.providerPlaceholder')}
          style={MODEL_PICKER_STYLE}
          options={[
            {
              disabled: !auth.serverDefaultAvailable,
              label: (
                <ProviderItemRender
                  name={t('heterogeneousStatus.apiMode.defaultProvider')}
                  provider={'lobehub'}
                />
              ),
              value: SERVER_DEFAULT_VALUE,
            },
            ...auth.providers.map(({ id, logo, name, source }) => ({
              disabled: !auth.providersAvailable,
              label: (
                <ProviderItemRender logo={logo} name={name || id} provider={id} source={source} />
              ),
              value: `${PROVIDER_VALUE_PREFIX}${id}`,
            })),
          ]}
          value={
            auth.serverDefaultSelected
              ? SERVER_DEFAULT_VALUE
              : boundProvider
                ? `${PROVIDER_VALUE_PREFIX}${boundProvider.providerId}`
                : undefined
          }
          onChange={(value) => {
            if (typeof value !== 'string') return;
            if (value === SERVER_DEFAULT_VALUE) {
              const first = auth.serverDefaultModels[0];
              if (first) void auth.setApiConfig({ model: first.model, source: 'server-default' });
              return;
            }
            const providerId = value.slice(PROVIDER_VALUE_PREFIX.length);
            const model = auth.modelsByProvider[providerId]?.[0];
            if (model) void auth.setApiConfig({ model: model.id, providerId, source: 'provider' });
          }}
        />
      </TooltipGroup>,
    ),
  );

  const modelLabel = t('heterogeneousStatus.apiMode.model');

  if (auth.serverDefaultSelected) {
    rows.push(
      auth.serverDefaultModel
        ? row(
            modelLabel,
            <TooltipGroup>
              <Select
                popupMatchSelectWidth
                className={modelPickerStyles.picker}
                disabled={!canEdit}
                style={MODEL_PICKER_STYLE}
                value={auth.serverDefaultModel}
                options={buildServerDefaultModelOptions(
                  auth.serverDefaultModels,
                  builtinAiModelList,
                )}
                onChange={(value) => {
                  if (typeof value === 'string')
                    void auth.setApiConfig({ model: value, source: 'server-default' });
                }}
              />
            </TooltipGroup>,
          )
        : row(
            modelLabel,
            auth.serverDefaultLoading ? (
              <Text type={'secondary'}>
                {t('heterogeneousStatus.apiMode.serverDefault.checking')}
              </Text>
            ) : (
              retryButton
            ),
            auth.serverDefaultLoading
              ? undefined
              : (auth.serverDefaultReason ??
                  t('heterogeneousStatus.apiMode.serverDefault.noModels')),
          ),
    );
    return rows;
  }

  if (!boundProvider) {
    rows.push(
      row(
        modelLabel,
        <Button onClick={() => navigate('/settings/provider')}>
          {t('heterogeneousStatus.apiMode.configureProvider')}
        </Button>,
        t(
          auth.type === 'codex'
            ? 'heterogeneousStatus.apiMode.noResponsesProviders'
            : 'heterogeneousStatus.apiMode.noProviders',
        ),
      ),
    );
    return rows;
  }

  rows.push(
    row(
      modelLabel,
      <ModelSelect
        initialWidth
        disabled={!canEdit || !auth.providersAvailable}
        placeholder={t('heterogeneousStatus.apiMode.modelPlaceholder')}
        popupWidth={360}
        providerIds={[boundProvider.providerId]}
        value={{ model: boundProvider.model, provider: boundProvider.providerId }}
        onChange={({ model, provider: providerId }) =>
          void auth.setApiConfig({
            model,
            providerId,
            smallFastModel:
              boundProvider.providerId === providerId ? boundProvider.smallFastModel : undefined,
          })
        }
      />,
    ),
  );

  if (auth.type === 'claude-code') {
    rows.push(
      row(
        t('heterogeneousStatus.apiMode.smallFastModel'),
        <ModelSelect
          allowClear
          initialWidth
          disabled={!canEdit}
          placeholder={t('heterogeneousStatus.apiMode.smallFastModelPlaceholder')}
          popupWidth={360}
          providerIds={[boundProvider.providerId]}
          value={
            boundProvider.smallFastModel
              ? { model: boundProvider.smallFastModel, provider: boundProvider.providerId }
              : undefined
          }
          onClear={() => void auth.setApiConfig({ ...boundProvider, smallFastModel: null })}
          onChange={({ model }) =>
            void auth.setApiConfig({ ...boundProvider, smallFastModel: model })
          }
        />,
        t('heterogeneousStatus.apiMode.smallFastModelDesc'),
      ),
    );
  }

  return rows;
};
