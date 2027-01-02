import type { RecoveryKind } from '@lobechat/device-key';
import { Tag } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

const LEVELS = {
  code: { color: 'warning', key: 'deviceSecurity.recovery.level.low' },
  passkey: { color: 'processing', key: 'deviceSecurity.recovery.level.standard' },
} as const satisfies Record<RecoveryKind, unknown>;

/** How safe a way to recover the master key is. Says what it rates: devices have another scale. */
const RecoveryLevelTag = ({ kind }: { kind: RecoveryKind }) => {
  const { t } = useTranslation('setting');
  return <Tag color={LEVELS[kind].color}>{t(LEVELS[kind].key)}</Tag>;
};

export default RecoveryLevelTag;
