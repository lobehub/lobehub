import { useDensity } from '@/styles/density';

const MODEL_ACTION_GLYPH_SIZE = { compact: 18, loose: 20 } as const;

export const useGenerationModelAction = () => {
  const { density, tokens } = useDensity();
  return {
    modelAction: { blockSize: tokens.rowHeight, size: MODEL_ACTION_GLYPH_SIZE[density] },
    modelIconSize: tokens.largeIconSize,
  };
};
