'use client';

import { cssVar, Flexbox, Icon } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import {
  AudioLines,
  BoltIcon,
  Grid3x3Icon,
  ImageIcon,
  MessageSquareTextIcon,
  MicIcon,
  MusicIcon,
  SplitIcon,
  VideoIcon,
} from 'lucide-react';
import { memo, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import ScrollableTabs from '@/components/ScrollableTabs';
import { useIsMobile } from '@/hooks/useIsMobile';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import DisabledModels from './DisabledModels';
import EmptyModels from './EmptyModels';
import EnabledModelList from './EnabledModelList';
import ModelTitle from './ModelTitle';
import { type ProviderSettingsContextValue } from './ProviderSettingsContext';
import { ProviderSettingsContext } from './ProviderSettingsContext';
import SearchResult from './SearchResult';
import SkeletonList from './SkeletonList';

interface ContentProps {
  id: string;
}

export const useModelTabs = () => {
  // preload common namespace to avoid Suspense remount when child components start using it (e.g. infinite scroll loading text)
  const { t } = useTranslation(['modelProvider', 'common']);
  const allModels = useAiInfraStore(aiModelSelectors.filteredAiProviderModelList, isEqual);

  // Count models by type (for all models, not just enabled)
  const modelCounts = useMemo(() => {
    const counts = {
      all: allModels.length,
      asr: 0,
      chat: 0,
      decision: 0,
      embedding: 0,
      image: 0,
      text2music: 0,
      tts: 0,
      video: 0,
    };

    allModels.forEach((model) => {
      const type = model.type;
      if (type && Object.prototype.hasOwnProperty.call(counts, type)) {
        counts[type as keyof typeof counts]++;
      }
    });

    return counts;
  }, [allModels]);

  // Tab definitions with counts (only show tabs with models > 0, except 'all' tab)
  return useMemo(() => {
    const formatTabLabel = (baseLabel: string, count: number) =>
      count > 0 ? `${baseLabel} (${count})` : baseLabel;

    const allTabs = [
      {
        count: modelCounts.all,
        icon: <Icon icon={Grid3x3Icon} />,
        key: 'all',
        label: formatTabLabel(t('providerModels.tabs.all'), modelCounts.all),
      },
      {
        count: modelCounts.chat,
        icon: <Icon icon={MessageSquareTextIcon} />,
        key: 'chat',
        label: formatTabLabel(t('providerModels.tabs.chat'), modelCounts.chat),
      },
      {
        count: modelCounts.image,
        icon: <Icon icon={ImageIcon} />,
        key: 'image',
        label: formatTabLabel(t('providerModels.tabs.image'), modelCounts.image),
      },
      {
        count: modelCounts.video,
        icon: <Icon icon={VideoIcon} />,
        key: 'video',
        label: formatTabLabel(t('providerModels.tabs.video'), modelCounts.video),
      },
      {
        count: modelCounts.embedding,
        icon: <Icon icon={BoltIcon} />,
        key: 'embedding',
        label: formatTabLabel(t('providerModels.tabs.embedding'), modelCounts.embedding),
      },
      {
        count: modelCounts.asr,
        icon: <Icon icon={MicIcon} />,
        key: 'asr',
        label: formatTabLabel(t('providerModels.tabs.asr'), modelCounts.asr),
      },
      {
        count: modelCounts.tts,
        icon: <Icon icon={AudioLines} />,
        key: 'tts',
        label: formatTabLabel(t('providerModels.tabs.tts'), modelCounts.tts),
      },
      {
        count: modelCounts.text2music,
        icon: <Icon icon={MusicIcon} />,
        key: 'text2music',
        label: formatTabLabel(t('providerModels.tabs.text2music'), modelCounts.text2music),
      },
      {
        count: modelCounts.decision,
        icon: <Icon icon={SplitIcon} />,
        key: 'decision',
        label: formatTabLabel(t('providerModels.tabs.decision'), modelCounts.decision),
      },
    ];

    // Only show tabs that have models (count > 0), but always show 'all' tab
    return allTabs.filter((tab) => tab.key === 'all' || tab.count > 0);
  }, [modelCounts, t]);
};

const Content = memo<ContentProps>(({ id }) => {
  const tabs = useModelTabs();
  const [activeTab, setActiveTab] = useState('all');

  const [isSearching, isEmpty, useFetchAiProviderModels] = useAiInfraStore((s) => [
    !!s.modelSearchKeyword,
    aiModelSelectors.isEmptyAiProviderModelList(s),
    s.useFetchAiProviderModels,
  ]);

  const { isLoading, error, mutate } = useFetchAiProviderModels(id);

  // Ensure active tab is available, fallback to 'all' if current tab is hidden
  const availableTabKeys = tabs.map((tab) => tab.key);
  const currentActiveTab = availableTabKeys.includes(activeTab) ? activeTab : 'all';

  if (isLoading && isEmpty) return <SkeletonList />;

  // Error before empty: a failed model-list fetch must not render as
  // "no models yet" (EmptyModels) — surface the reason + Retry (ux Read §1.1).
  if (error && isEmpty)
    return <AsyncError error={error} variant={'block'} onRetry={() => mutate()} />;

  if (isSearching) return <SearchResult />;

  return isEmpty ? (
    <EmptyModels provider={id} />
  ) : (
    <Flexbox>
      <ScrollableTabs
        activeKey={currentActiveTab}
        items={tabs}
        size="small"
        variant="square"
        wrapperStyle={{ marginBottom: 12, marginLeft: -6 }}
        onChange={setActiveTab}
      />
      <EnabledModelList activeTab={currentActiveTab} />
      <DisabledModels activeTab={currentActiveTab} providerId={id} />
    </Flexbox>
  );
});

interface ModelListProps extends ProviderSettingsContextValue {
  id: string;
}

const ModelList = memo<ModelListProps>(
  ({ id, showModelFetcher, sdkType, showAddNewModel, showDeployName, modelEditable = true }) => {
    const mobile = useIsMobile();

    return (
      <ProviderSettingsContext
        value={{ modelEditable, sdkType, showAddNewModel, showDeployName, showModelFetcher }}
      >
        <Flexbox
          gap={16}
          paddingInline={mobile ? 12 : 0}
          style={{
            background: mobile ? cssVar.colorBgContainer : undefined,
            paddingBottom: 16,
            paddingTop: 8,
          }}
        >
          <ModelTitle
            provider={id}
            showAddNewModel={showAddNewModel}
            showModelFetcher={showModelFetcher}
          />
          <Suspense fallback={<SkeletonList />}>
            <Content id={id} />
          </Suspense>
        </Flexbox>
      </ProviderSettingsContext>
    );
  },
);

export default ModelList;
