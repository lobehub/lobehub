'use client';

import { Block, Icon, Tag } from '@lobehub/ui';
import { Layers } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ImageItem from '@/components/ImageItem';

import { ActionButtons } from './ActionButtons';
import { styles } from './styles';
import { type SuccessStateProps } from './types';
import { getThumbnailMaxWidth } from './utils';

// Success state component
export const SuccessState = memo<SuccessStateProps>(
  ({
    generation,
    generationBatch,
    prompt,
    aspectRatio,
    onDelete,
    onDownload,
    onOpenLayers,
    onCopySeed,
    onShare,
    seedTooltip,
  }) => {
    const { t } = useTranslation('image');
    const layerCount =
      generation.asset && 'layers' in generation.asset ? (generation.asset.layers?.length ?? 0) : 0;

    return (
      <Block
        align={'center'}
        className={styles.imageContainer}
        justify={'center'}
        variant={'filled'}
        style={{
          aspectRatio,
          maxWidth: getThumbnailMaxWidth(generation, generationBatch),
        }}
      >
        <ImageItem
          alt={prompt}
          style={{ height: '100%', width: '100%' }}
          // Thumbnail quality is too bad
          url={generation.asset!.url}
          preview={{
            src: generation.asset!.url,
          }}
        />
        {onOpenLayers && layerCount > 0 && (
          // Always visible, unlike the hover actions, so a layered result reads as one
          <Tag className={styles.layerBadge} icon={<Icon icon={Layers} />} onClick={onOpenLayers}>
            {t('generation.layers.badge', { count: layerCount })}
          </Tag>
        )}
        <ActionButtons
          showDownload
          seedTooltip={seedTooltip}
          showCopySeed={!!generation.seed}
          onCopySeed={onCopySeed}
          onDelete={onDelete}
          onDownload={onDownload}
          onOpenLayers={onOpenLayers}
          onShare={onShare}
        />
      </Block>
    );
  },
);

SuccessState.displayName = 'SuccessState';
