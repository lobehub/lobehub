import type { DeviceKeyLevel } from '@lobechat/electron-client-ipc';
import { Tag } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

const LEVELS = {
  file: { color: 'error', key: 'deviceSecurity.level.file' },
  hardware: { color: 'success', key: 'deviceSecurity.level.hardware' },
  system: { color: 'warning', key: 'deviceSecurity.level.system' },
} as const satisfies Record<DeviceKeyLevel, unknown>;

/** How well a device keeps its key. Nothing for a level this version does not know. */
const LevelTag = ({ level: name }: { level: string }) => {
  const { t } = useTranslation('setting');
  if (!Object.hasOwn(LEVELS, name)) return null;
  const level = LEVELS[name as DeviceKeyLevel];
  return <Tag color={level.color}>{t(level.key)}</Tag>;
};

export default LevelTag;
