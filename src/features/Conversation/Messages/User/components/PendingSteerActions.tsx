import { ActionIconGroup, Flexbox, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Pencil, Trash2 } from 'lucide-react';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { PendingSteerState } from '@/store/chat/slices/operation/queueView';

import { revealStyles } from '../../../ChatItem/revealStyles';

const styles = stylex.create({
  hint: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextDescription,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  overlay: {
    position: 'absolute',
    insetInline: 0,
    visibility: 'visible',
    pointerEvents: { 'default': null, ':empty': 'none' },
  },
  sendNow: {
    cursor: 'pointer',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: '4px',
    fontFamily: 'inherit',
    fontSize: '12px',
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorTextSecondary },
    whiteSpace: 'nowrap',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
});

interface PendingSteerActionsProps {
  /** Being taken back for this; both actions wait for the answer. */
  busy?: 'delete' | 'edit';
  /** Say when it is read, with "Send now". The last pending bubble says it for all. */
  caption?: boolean;
  onDelete?: () => void;
  onEdit?: () => void;
  onSendNow?: () => void;
  showStopHint?: boolean;
  state: PendingSteerState;
}

/**
 * Where a steered message the agent has not read yet is, and what can be done
 * with it. It takes the place the message's action bar has once it is read, so
 * no state changes the height of the row.
 */
const PendingSteerActions = memo<PendingSteerActionsProps>(
  ({ busy, caption, onDelete, onEdit, onSendNow, showStopHint, state }) => {
    const { t } = useTranslation('chat');
    const reduced = useReducedMotion();

    return (
      <Flexbox
        horizontal
        align={'center'}
        data-action-overlay=""
        gap={6}
        justify={'flex-end'}
        {...stylex.props(styles.overlay)}
      >
        {state !== 'waiting' ? (
          <AnimatePresence initial={false}>
            {showStopHint && (
              <m.span
                aria-hidden
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                initial={{ opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.18 }}
                {...stylex.props(styles.hint)}
              >
                {t('pendingSteer.stopping')}
              </m.span>
            )}
          </AnimatePresence>
        ) : (
          <>
            {onEdit && onDelete && (
              <div {...stylex.props(revealStyles.menubar)}>
                <ActionIconGroup
                  items={[
                    {
                      disabled: !!busy,
                      icon: Pencil,
                      key: 'edit',
                      label: t('inputQueue.edit'),
                      loading: busy === 'edit',
                    },
                    {
                      disabled: !!busy,
                      icon: Trash2,
                      key: 'delete',
                      label: t('inputQueue.delete'),
                      loading: busy === 'delete',
                    },
                  ]}
                  onActionClick={({ key }) => (key === 'edit' ? onEdit() : onDelete())}
                />
              </div>
            )}
            {caption && <span {...stylex.props(styles.hint)}>{t('pendingSteer.hint')}</span>}
            {caption && onSendNow && (
              <>
                <span {...stylex.props(styles.hint)}>·</span>
                <Tooltip title={t('pendingSteer.sendNowTooltip')}>
                  <button type={'button'} {...stylex.props(styles.sendNow)} onClick={onSendNow}>
                    {t('pendingSteer.sendNow')}
                  </button>
                </Tooltip>
              </>
            )}
          </>
        )}
      </Flexbox>
    );
  },
);

PendingSteerActions.displayName = 'PendingSteerActions';

export default PendingSteerActions;
