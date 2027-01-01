import { cssVar } from '@lobehub/ui';
import type { CSSProperties } from 'react';

interface TileState {
  disabled: boolean;
  selected: boolean;
}

/**
 * A pickable tile. The fill and the bold label mark the chosen one; its border is only one
 * step stronger than the others, so it does not outweigh the settings below.
 */
export const getTileStyle = ({ disabled, selected }: TileState): CSSProperties => ({
  background: selected ? cssVar.colorFillSecondary : 'transparent',
  border: `1px solid ${selected ? cssVar.colorBorder : cssVar.colorBorderSecondary}`,
  borderRadius: 10,
  cursor: disabled ? 'not-allowed' : 'pointer',
  minWidth: 0,
  opacity: disabled ? 0.5 : 1,
  padding: '10px 12px',
});
