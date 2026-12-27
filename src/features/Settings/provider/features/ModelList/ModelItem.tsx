import { isPreserveThinkingConfigurable } from '@lobechat/mecha/preserveThinking';
import {
  ActionIcon,
  confirmModal,
  copyToClipboard,
  cssVar,
  Flexbox,
  Switch,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LucidePencil, TrashIcon } from 'lucide-react';
import { type AiProviderModelListItem } from 'model-bank';
import { AiModelSourceEnum } from 'model-bank/aiModel';
import React, { memo, use, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';
import { ModelInfoTags } from '@/components/ModelSelect';
import NewModelBadge from '@/components/ModelSelect/NewModelBadge';
import RoutingBadge from '@/components/ModelSelect/RoutingBadge';
import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@/const/iconSize';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePermission } from '@/hooks/usePermission';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';
import { useInterfaceDensity } from '@/styles/density';

import { createModelConfigModal } from './ModelConfigModal';
import { formatModelPricingLabels } from './pricingLabels';
import { ProviderSettingsContext } from './ProviderSettingsContext';

const styles = stylex.create({
  config: {
    opacity: { default: 0, [stylex.when.ancestor(':hover')]: 1 },
    transition: 'all 100ms ease-in-out',
  },
  container: {
    position: 'relative',
    borderRadius: `${sxVar.borderRadiusLG}px`,
    transition: 'all 200ms ease-in-out',
    backgroundColor: { 'default': null, ':hover': sxVar.colorFillTertiary },
  },
});

interface ModelItemProps extends AiProviderModelListItem {
  enabled: boolean;
  id: string;
  isAzure?: boolean;
  releasedAt?: string;
  removed?: boolean;
}

const ModelItem = memo<ModelItemProps>(
  ({
    displayName,
    id,
    enabled,
    // removed,
    releasedAt,
    pricing,
    source,
    contextWindowTokens,
    abilities,
    settings,
    type,
  }) => {
    const { t } = useTranslation(['modelProvider', 'components', 'models', 'common']);
    const { modelEditable, showDeployName } = use(ProviderSettingsContext);
    const { allowed: canManageProvider, reason } = usePermission('manage_provider_key');
    const compact = useInterfaceDensity() === 'compact';

    const [activeAiProvider, isModelLoading, toggleModelEnabled, removeAiModel] = useAiInfraStore(
      (s) => [
        s.activeAiProvider,
        aiModelSelectors.isModelLoading(id)(s),
        s.toggleModelEnabled,
        s.removeAiModel,
      ],
    );

    const [checked, setChecked] = useState(enabled);

    const content = [
      releasedAt && t('providerModels.item.releasedAt', { releasedAt }),
      ...formatModelPricingLabels(type, pricing, t),
    ].filter(Boolean) as string[];

    const copyModelId = async () => {
      await copyToClipboard(id);
      toast.success(t('copySuccess', { ns: 'common' }));
    };

    const isMobile = useIsMobile();

    const NewTag = <NewModelBadge releasedAt={releasedAt} />;

    const ModelIdTag = (
      <Tag style={{ cursor: 'pointer', marginRight: 0 }} onClick={copyModelId}>
        {id}
      </Tag>
    );

    const canToggle = modelEditable || type !== 'embedding';

    const EnableSwitch = canToggle ? (
      <Switch
        checked={checked}
        disabled={!canManageProvider}
        loading={isModelLoading}
        size={'small'}
        onChange={async (e) => {
          if (!canManageProvider) return;
          setChecked(e);
          await toggleModelEnabled({ enabled: e, id, source, type });
        }}
      />
    ) : null;

    const canEditModel = modelEditable && canManageProvider;
    // Personal settings need no right to edit the model itself.
    const hasPreferences =
      type === 'chat' &&
      isPreserveThinkingConfigurable({
        extendParams: settings?.extendParams,
        model: id,
        provider: activeAiProvider ?? '',
        reasoning: abilities?.reasoning,
      });
    const canConfigure = canEditModel || hasPreferences;

    const Actions =
      (modelEditable || hasPreferences) &&
      ((style?: React.CSSProperties) => (
        <Flexbox horizontal className={stylex.props(styles.config).className} style={style}>
          <ActionIcon
            disabled={!canConfigure}
            icon={LucidePencil}
            size={'small'}
            title={canConfigure ? t('providerModels.item.config') : reason}
            onClick={(e) => {
              e.stopPropagation();
              if (!canConfigure) return;
              createModelConfigModal({ id, preferencesOnly: !canEditModel, showDeployName });
            }}
          />
          {modelEditable && source !== AiModelSourceEnum.Builtin && (
            <ActionIcon
              disabled={!canManageProvider}
              icon={TrashIcon}
              size={'small'}
              title={canManageProvider ? t('providerModels.item.delete.title') : reason}
              onClick={() => {
                if (!canManageProvider) return;
                confirmModal({
                  cancelText: t('cancel', { ns: 'common' }),
                  content: t('providerModels.item.delete.confirm', {
                    displayName: displayName || id,
                  }),
                  okButtonProps: {
                    danger: true,
                  },
                  okText: t('delete', { ns: 'common' }),
                  onOk: async () => {
                    await removeAiModel(id, activeAiProvider!);
                    toast.success(t('providerModels.item.delete.success'));
                  },
                  title: t('providerModels.item.delete.title'),
                });
              }}
            />
          )}
        </Flexbox>
      ));

    const dom = isMobile ? (
      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        justify={'space-between'}
        padding={'12px 6px'}
        width={'100%'}
      >
        <Flexbox horizontal align={'center'} flex={1} gap={16} style={{ minWidth: 0 }}>
          <ModelIcon model={id} size={ICON_DISPLAY_SIZE.sm} />
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={8}>
              {displayName || id}
              <RoutingBadge id={id} provider={activeAiProvider} />
              <Flexbox horizontal align={'center'} gap={8}>
                <ModelInfoTags
                  placement={'top'}
                  {...abilities}
                  contextWindowTokens={contextWindowTokens}
                />
              </Flexbox>
            </Flexbox>
            <div>
              {ModelIdTag}
              {NewTag}
            </div>
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={4}>
          {Actions && Actions({ opacity: 1 })}
          {EnableSwitch}
        </Flexbox>
      </Flexbox>
    ) : (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.container, stylex.defaultMarker()).className}
        gap={24}
        justify={'space-between'}
        paddingBlock={compact ? 4 : 12}
        paddingInline={12}
        style={compact ? { minHeight: 40 } : undefined}
        width={'100%'}
      >
        <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 0 }}>
          <ModelIcon model={id} size={compact ? ICON_SIZE.xxl : ICON_DISPLAY_SIZE.sm} />
          <Flexbox flex={1} gap={compact ? 0 : 2} style={{ minWidth: 0 }}>
            <Flexbox
              horizontal
              align={'center'}
              gap={8}
              style={compact ? { fontSize: 13 } : undefined}
            >
              {displayName || id}
              <RoutingBadge id={id} provider={activeAiProvider} />
              {ModelIdTag}
              {NewTag}
              {Actions && Actions()}
            </Flexbox>
            <Flexbox horizontal align={'baseline'} gap={8}>
              {content.length > 0 && (
                <Text
                  style={{
                    color: cssVar.colorTextSecondary,
                    fontSize: 12,
                    lineHeight: compact ? '16px' : undefined,
                    marginBottom: 0,
                  }}
                >
                  {content.join(' · ')}
                </Text>
              )}
            </Flexbox>
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={8}>
          <ModelInfoTags
            placement={'top'}
            {...abilities}
            contextWindowTokens={contextWindowTokens}
          />
          {/*{removed && (*/}
          {/*  <Tooltip*/}
          {/*    overlayStyle={{ maxWidth: 300 }}*/}
          {/*    placement={'top'}*/}
          {/*    style={{ pointerEvents: 'none' }}*/}
          {/*    title={t('ModelSelect.removed')}*/}
          {/*  >*/}
          {/*    <ActionIcon icon={Recycle} style={{ color: theme.colorWarning }} />*/}
          {/*  </Tooltip>*/}
          {/*)}*/}
          {EnableSwitch}
        </Flexbox>
      </Flexbox>
    );

    return dom;
  },
);

export default ModelItem;
