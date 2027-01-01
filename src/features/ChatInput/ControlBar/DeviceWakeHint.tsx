import { textStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

const styles = stylex.create({
  hint: {
    color: cssVar.colorTextTertiary,
    flex: 'none',
    fontSize: '12px',
    paddingInline: '4px',
    whiteSpace: 'nowrap',
  },
});

interface DeviceWakeHintProps {
  /** Custom wake message (e.g. naming the Brain cloud machine during Brain-Hand split). */
  label?: string;
}

/** Sits right after the device chip (or workspace controls) while a cloud machine is waking up. */
const DeviceWakeHint = ({ label }: DeviceWakeHintProps) => {
  const { t } = useTranslation('chat');

  return (
    <span {...stylex.props(styles.hint)}>
      <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>
        {label || t('platformAgent.deviceGuard.waking.title')}
      </span>
    </span>
  );
};

export default DeviceWakeHint;
