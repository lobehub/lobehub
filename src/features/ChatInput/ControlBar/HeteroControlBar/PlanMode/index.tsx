'use client';

import { Button, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ClipboardClock, ClipboardList } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { usePlanMode } from './usePlanMode';

const styles = stylex.create({
  // Hidden on a narrow bar like the other chips' labels; the tooltip still names it.
  label: {
    display: {
      'default': null,
      '@container runtimebar (width < 600px)': 'none',
    },
  },
  nextTurn: {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  },
  off: { fontSize: cssVar.fontSizeSM, color: cssVar.colorTextSecondary },
  on: {
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorPrimary,
    backgroundColor: cssVar.colorPrimaryBg,
    backgroundImage: 'none',
  },
});

interface PlanModeSwitchProps {
  agentId: string;
  topicId: string | null | undefined;
}

/**
 * The composer's Codex Plan switch. Not a
 * permission mode: Codex keeps allowing every action; in plan it proposes a
 * plan instead of carrying the request out.
 */
const PlanModeSwitch = ({ agentId, topicId }: PlanModeSwitchProps) => {
  const { t } = useTranslation('chat');
  const { enabled, nextTurnPending, setEnabled, unavailable } = usePlanMode(agentId, topicId);
  const statusId = useId();
  const nextTurn = nextTurnPending ? t('heteroAgent.planMode.nextTurn') : undefined;

  const tooltip = unavailable
    ? t(`heteroAgent.planMode.unavailable.${unavailable}`)
    : t(enabled ? 'heteroAgent.planMode.tooltipOn' : 'heteroAgent.planMode.tooltipOff');

  return (
    <Flexbox horizontal align={'center'} data-testid={'hetero-plan-mode'}>
      <span id={statusId} role="status" {...stylex.props(styles.nextTurn)}>
        {nextTurn}
      </span>
      <Tooltip title={nextTurn ? `${nextTurn} · ${tooltip}` : tooltip}>
        {/* The wrapper keeps the tooltip on a disabled button. */}
        <span>
          <Button
            aria-describedby={nextTurn ? statusId : undefined}
            aria-label={t('heteroAgent.planMode.label')}
            aria-pressed={enabled}
            className={stylex.props(enabled && !unavailable ? styles.on : styles.off).className}
            disabled={!!unavailable}
            size="small"
            variant={'ghost'}
            onClick={() => void setEnabled(!enabled)}
          >
            <Flexbox horizontal align={'center'} gap={6}>
              <Icon icon={nextTurn ? ClipboardClock : ClipboardList} />
              <span {...stylex.props(styles.label)}>{t('heteroAgent.planMode.label')}</span>
            </Flexbox>
          </Button>
        </span>
      </Tooltip>
    </Flexbox>
  );
};

export default PlanModeSwitch;
