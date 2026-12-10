'use client';

import { ActionIcon, Button, Flexbox, Image, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Download } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDownloadImage } from '@/hooks/useDownloadImage';
import { type ImageGenerationLayer } from '@/types/generation';
import { inferFileExtensionFromImageUrl } from '@/utils/url';

const styles = stylex.create({
  // Checkerboard so transparent areas of a layer read as transparent, not white
  canvas: {
    overflow: 'hidden',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: `linear-gradient(45deg, ${cssVar.colorFillSecondary} 25%, transparent 25%), linear-gradient(-45deg, ${cssVar.colorFillSecondary} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${cssVar.colorFillSecondary} 75%), linear-gradient(-45deg, transparent 75%, ${cssVar.colorFillSecondary} 75%)`,
    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
    backgroundSize: '16px 16px',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
    gap: '16px',
  },
});

interface LayersContentProps {
  /** File name stem shared by every layer download, e.g. `prompt_2026-12-11_10-00-00` */
  fileBaseName: string;
  layers: ImageGenerationLayer[];
}

const getLayerFileName = (fileBaseName: string, layer: ImageGenerationLayer, index: number) =>
  `${fileBaseName}_layer-${index}.${inferFileExtensionFromImageUrl(layer.url) || 'png'}`;

export const LayersContent = memo<LayersContentProps>(({ fileBaseName, layers }) => {
  const { t } = useTranslation('image');
  const { downloadImage } = useDownloadImage();
  const [isDownloadingAll, setIsDownloadingAll] = useState(false);

  const handleDownloadAll = async () => {
    setIsDownloadingAll(true);
    try {
      // Sequential so the browser does not drop parallel download prompts
      for (const [index, layer] of layers.entries()) {
        try {
          await downloadImage(layer.url, getLayerFileName(fileBaseName, layer, index));
        } catch {
          // downloadImage already showed the failure toast; keep saving the remaining layers
        }
      }
    } finally {
      setIsDownloadingAll(false);
    }
  };

  return (
    <Flexbox gap={16} padding={16}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
        <Text type={'secondary'}>{t('generation.layers.description')}</Text>
        <Button icon={Download} loading={isDownloadingAll} onClick={handleDownloadAll}>
          {t('generation.layers.downloadAll')}
        </Button>
      </Flexbox>
      <div {...stylex.props(styles.grid)}>
        {layers.map((layer, index) => {
          const label =
            index === 0
              ? t('generation.layers.background')
              : t('generation.layers.layer', { index });

          return (
            <Flexbox gap={8} key={layer.url}>
              <div
                className={stylex.props(styles.canvas).className}
                style={{
                  aspectRatio:
                    layer.width && layer.height ? `${layer.width} / ${layer.height}` : '1 / 1',
                }}
              >
                <Image
                  alt={label}
                  objectFit={'contain'}
                  preview={{ src: layer.url }}
                  src={layer.thumbnailUrl || layer.url}
                  style={{ height: '100%', width: '100%' }}
                  variant={'borderless'}
                />
              </div>
              <Flexbox horizontal align={'center'} justify={'space-between'}>
                <Text weight={500}>{label}</Text>
                <ActionIcon
                  icon={Download}
                  size={'small'}
                  title={t('generation.actions.download')}
                  onClick={() =>
                    downloadImage(layer.url, getLayerFileName(fileBaseName, layer, index))
                  }
                />
              </Flexbox>
            </Flexbox>
          );
        })}
      </div>
    </Flexbox>
  );
});

LayersContent.displayName = 'LayersContent';
