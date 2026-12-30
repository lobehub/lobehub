'use client';

import { DEFAULT_CHAT_IMAGE_RESOLUTIONS } from 'model-bank/aiModel';
import { memo } from 'react';

import LevelSlider from './LevelSlider';

export interface ImageResolutionSliderProps {
  /** The model's levels (`parameters.resolution.enum` on its card); 1K / 2K / 4K by default. */
  levels?: readonly string[];
  onChange?: (value: string) => void;
  value?: string;
}

/**
 * Controlled by the form item that renders it. A value picked on another model (8K) that this
 * model does not list shows as the first level, which is the size the request falls back to.
 */
const ImageResolutionSlider = memo<ImageResolutionSliderProps>(
  ({ levels = DEFAULT_CHAT_IMAGE_RESOLUTIONS, onChange, value }) => {
    const defaultValue = levels[0];

    return (
      <LevelSlider<string>
        defaultValue={defaultValue}
        levels={levels}
        style={{ minWidth: 150 }}
        value={value && levels.includes(value) ? value : defaultValue}
        onChange={onChange}
      />
    );
  },
);

export default ImageResolutionSlider;
