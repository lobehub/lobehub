import type { StreamQuality } from '@lobechat/electron-client-ipc/streaming';
import type { DropdownItem } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { BITRATES, RESOLUTIONS, SCALES } from './client/qualityPreference';

export interface QualityMenuOptions {
  deviceName: string;
  disabled: boolean;
  onChange: (patch: StreamQuality) => void;
  quality: StreamQuality;
  /** The streamed Mac opens the desktop and windows at a chosen size; other sources keep theirs. */
  resizable: boolean;
  /** The streamed Mac follows the pixel density; undefined until it has said. */
  scaleSupported?: boolean;
  /** Undefined until the streamed Mac has said whether it follows the limits. */
  supported?: boolean;
}

/** The picture limits as a menu, and how its button presents them. */
export const useQualityMenu = (options: QualityMenuOptions) => {
  const { deviceName, onChange, quality, resizable, scaleSupported, supported } = options;
  const scalable = resizable && scaleSupported === true;
  const { t } = useTranslation('device');
  const disabled = options.disabled || !supported;
  const limited =
    quality.maxBitrate !== undefined ||
    (resizable && quality.maxShortSide !== undefined) ||
    (scalable && quality.scale !== undefined);

  const choices = (
    name: keyof StreamQuality,
    values: number[],
    label: (value: number) => string,
  ): DropdownItem[] =>
    [undefined, ...values].map((value) => ({
      checked: quality[name] === value,
      closeOnClick: true,
      key: `${name}-${value ?? 'auto'}`,
      label: value === undefined ? t('streaming.quality.auto') : label(value),
      onCheckedChange: () => onChange({ [name]: value }),
      type: 'checkbox' as const,
    }));

  const items: DropdownItem[] = [
    ...(resizable
      ? [
          {
            children: choices('maxShortSide', RESOLUTIONS, (value) => `${value}p`),
            key: 'resolution',
            label: t('streaming.quality.resolution'),
            type: 'group' as const,
          },
          ...(scalable
            ? [
                {
                  children: choices('scale', SCALES, (value) =>
                    t(
                      value === 2
                        ? 'streaming.quality.scaleSharp'
                        : 'streaming.quality.scaleStandard',
                    ),
                  ),
                  key: 'scale',
                  label: t('streaming.quality.scale'),
                  type: 'group' as const,
                },
              ]
            : []),
          { type: 'divider' as const },
        ]
      : []),
    {
      children: choices('maxBitrate', BITRATES, (value) => `${value / 1_000_000} Mbps`),
      key: 'bitrate',
      label: t('streaming.quality.maxBitrate'),
      type: 'group' as const,
    },
  ];

  return {
    active: !disabled && limited,
    disabled,
    items,
    title:
      supported === false
        ? t('streaming.quality.outdated', { name: deviceName })
        : t('streaming.quality.title'),
  };
};
