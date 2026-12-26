'use client';

import { ActionIcon, Button, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Download, Eye, EyeOff } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDownloadImage } from '@/hooks/useDownloadImage';
import { type ImageGenerationLayer } from '@/types/generation';
import { inferFileExtensionFromImageUrl } from '@/utils/url';

const NARROW = '@media (max-width: 720px)';

/**
 * Grey checkerboard behind transparent layers. A white-on-white board hides white text layers,
 * so the squares stay grey on both themes; small thumbnails use the darker pair because a few
 * pixels of white text need more contrast to read.
 */
const checkerboard = (size: number, base: string, square: string) => ({
  backgroundColor: base,
  backgroundImage: `linear-gradient(45deg, ${square} 25%, transparent 25%), linear-gradient(-45deg, ${square} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${square} 75%), linear-gradient(-45deg, transparent 75%, ${square} 75%)`,
  backgroundPosition: `0 0, 0 ${size / 2}px, ${size / 2}px -${size / 2}px, -${size / 2}px 0`,
  backgroundSize: `${size}px ${size}px`,
});

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: { default: 'row', [NARROW]: 'column' },
    minHeight: 0,
  },
  stage: {
    display: 'flex',
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 0,
    padding: '32px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  // The composite stays in flow and sizes the canvas; every layer stacks on it
  canvas: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: cssVar.borderRadius,
    boxShadow: cssVar.boxShadowTertiary,
    ...checkerboard(16, cssVar.colorFill, cssVar.colorTextQuaternary),
  },
  baseImage: {
    display: 'block',
    maxWidth: '100%',
    // Narrow screens stack the panel below, so keep its download button in view
    maxHeight: { default: 'min(64vh, 640px)', [NARROW]: '40vh' },
  },
  overlayImage: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'fill',
  },
  layerImage: {
    transitionDuration: '0.2s',
    transitionProperty: 'opacity',
    transitionTimingFunction: cssVar.motionEaseInOut,
  },
  hidden: { opacity: 0 },
  // Other layers while one is soloed: faint enough to read as context, not content
  dimmed: { opacity: 0.12 },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    width: { default: '288px', [NARROW]: '100%' },
    borderInlineStartWidth: { default: '1px', [NARROW]: '0' },
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderBlockStartWidth: { default: '0', [NARROW]: '1px' },
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  panelHeader: {
    paddingBlockStart: '16px',
    paddingBlockEnd: '8px',
    paddingInline: '16px',
  },
  list: {
    display: 'flex',
    flexGrow: 1,
    flexDirection: 'column',
    gap: '2px',
    overflowY: 'auto',
    paddingInline: '8px',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    paddingBlock: '6px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    transitionDuration: '0.15s',
    transitionProperty: 'background-color',
  },
  rowActive: { backgroundColor: cssVar.colorFillTertiary },
  rowHidden: { opacity: 0.5 },
  thumb: {
    overflow: 'hidden',
    flexShrink: 0,
    width: '44px',
    height: '44px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusSM,
    ...checkerboard(8, cssVar.colorTextQuaternary, cssVar.colorTextTertiary),
  },
  thumbImage: {
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: 'contain',
  },
  rowLabel: { flexGrow: 1, minWidth: 0 },
  footer: { padding: '16px' },
});

interface LayersContentProps {
  /** Composite of all layers; shown until every layer has loaded so the stage never shows a partial stack */
  compositeUrl: string;
  /** File name stem shared by every layer download, e.g. `prompt_2026-12-11_10-00-00` */
  fileBaseName: string;
  layers: ImageGenerationLayer[];
}

const getLayerFileName = (fileBaseName: string, layer: ImageGenerationLayer, index: number) =>
  `${fileBaseName}_layer-${index}.${inferFileExtensionFromImageUrl(layer.url) || 'png'}`;

export const LayersContent = memo<LayersContentProps>(({ compositeUrl, fileBaseName, layers }) => {
  const { t } = useTranslation('image');
  const { downloadImage } = useDownloadImage();
  const [isDownloadingAll, setIsDownloadingAll] = useState(false);
  const [hiddenLayers, setHiddenLayers] = useState<ReadonlySet<number>>(() => new Set());
  /** Layer under the pointer or keyboard focus; the stage shows it alone */
  const [soloLayer, setSoloLayer] = useState<number>();
  const [settledLayerCount, setSettledLayerCount] = useState(0);
  const layersReady = settledLayerCount >= layers.length;
  const settleLayer = () => setSettledLayerCount((count) => count + 1);

  const getLabel = (index: number) =>
    index === 0 ? t('generation.layers.background') : t('generation.layers.layer', { index });

  const toggleLayer = (index: number) =>
    setHiddenLayers((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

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

  const getStageVisibility = (index: number) => {
    // Hiding wins over soloing: the pointer usually still rests on the row whose eye was clicked
    if (!layersReady || hiddenLayers.has(index)) return styles.hidden;
    if (soloLayer !== undefined && soloLayer !== index) return styles.dimmed;
    return undefined;
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.stage)}>
        <div {...stylex.props(styles.canvas)}>
          <img
            alt={t('generation.layers.composite')}
            src={compositeUrl}
            {...stylex.props(styles.baseImage, styles.layerImage, layersReady && styles.hidden)}
          />
          {layers.map((layer, index) => (
            <img
              alt={getLabel(index)}
              key={layer.url}
              src={layer.url}
              onError={settleLayer}
              onLoad={settleLayer}
              {...stylex.props(styles.overlayImage, styles.layerImage, getStageVisibility(index))}
            />
          ))}
        </div>
      </div>

      <div {...stylex.props(styles.panel)}>
        <div {...stylex.props(styles.panelHeader)}>
          <Text fontSize={12} type={'secondary'}>
            {t('generation.layers.description')}
          </Text>
        </div>
        {/* Top layer first, as in design tools, so the list reads in the order you see it */}
        <div {...stylex.props(styles.list)} onMouseLeave={() => setSoloLayer(undefined)}>
          {layers
            .map((layer, index) => ({ index, layer }))
            .reverse()
            .map(({ index, layer }) => {
              const label = getLabel(index);
              const isHidden = hiddenLayers.has(index);

              return (
                <div
                  key={layer.url}
                  onBlur={() => setSoloLayer(undefined)}
                  // Keyboard focus only: a clicked eye toggle keeps focus, and soloing on it would
                  // keep showing the layer the click just hid
                  onMouseEnter={() => setSoloLayer(index)}
                  onFocus={(event) => {
                    if (event.target.matches(':focus-visible')) setSoloLayer(index);
                  }}
                  {...stylex.props(
                    styles.row,
                    soloLayer === index && styles.rowActive,
                    isHidden && styles.rowHidden,
                  )}
                >
                  <div {...stylex.props(styles.thumb)}>
                    <img
                      alt={label}
                      src={layer.thumbnailUrl || layer.url}
                      {...stylex.props(styles.thumbImage)}
                    />
                  </div>
                  <Text ellipsis {...stylex.props(styles.rowLabel)} weight={500}>
                    {label}
                  </Text>
                  <ActionIcon
                    icon={isHidden ? EyeOff : Eye}
                    size={'small'}
                    title={t(isHidden ? 'generation.layers.show' : 'generation.layers.hide')}
                    onClick={() => toggleLayer(index)}
                  />
                  <ActionIcon
                    icon={Download}
                    size={'small'}
                    title={t('generation.actions.download')}
                    onClick={() =>
                      downloadImage(layer.url, getLayerFileName(fileBaseName, layer, index))
                    }
                  />
                </div>
              );
            })}
        </div>
        <div {...stylex.props(styles.footer)}>
          <Button
            block
            icon={Download}
            loading={isDownloadingAll}
            type={'primary'}
            onClick={handleDownloadAll}
          >
            {t('generation.layers.downloadAll')}
          </Button>
        </div>
      </div>
    </div>
  );
});

LayersContent.displayName = 'LayersContent';
