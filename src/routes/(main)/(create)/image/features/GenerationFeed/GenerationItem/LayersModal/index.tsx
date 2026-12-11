'use client';

import { createModal } from '@lobehub/ui';
import { t } from 'i18next';

import { type ImageGenerationLayer } from '@/types/generation';

import { LayersContent } from './LayersContent';

/** Opens the layers of a layer decomposition for preview and per-layer download. */
export const openLayersModal = (params: {
  compositeUrl: string;
  fileBaseName: string;
  layers: ImageGenerationLayer[];
}) =>
  createModal({
    content: (
      <LayersContent
        compositeUrl={params.compositeUrl}
        fileBaseName={params.fileBaseName}
        layers={params.layers}
      />
    ),
    footer: false,
    maskClosable: true,
    styles: { content: { padding: 0 } },
    title: t('generation.layers.title', { count: params.layers.length, ns: 'image' }),
    width: 'min(92vw, 1080px)',
  });
