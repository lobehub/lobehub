import { useDensity } from '@/styles/density';

const CHIP_HEIGHT = { compact: 22, loose: 24 } as const;

export const useTaskChipMetrics = () => {
  const { density, tokens } = useDensity();
  return {
    avatarSize: tokens.iconSize,
    chip: {
      gap: tokens.spaceXs,
      height: CHIP_HEIGHT[density],
      paddingBlock: 3,
      paddingInline: tokens.spaceSm,
    },
  };
};
