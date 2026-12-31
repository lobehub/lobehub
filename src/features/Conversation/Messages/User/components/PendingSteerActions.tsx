import { ActionIconGroup, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LoaderCircle, Pencil, Trash2 } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { PendingSteerState } from '@/store/chat/slices/operation/queueView';

import { revealStyles } from '../../../ChatItem/revealStyles';

const styles = stylex.create({
  // Taller than the caption, without making the row taller than the time line a
  // read message has here: what follows the bubble would move.
  actions: { marginBlock: '-5px' },
  hint: { fontSize: '12px', color: cssVar.colorTextDescription, whiteSpace: 'nowrap' },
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
  state: PendingSteerState;
}

/**
 * Where a steered message the agent has not read yet is, and what can be done
 * with it. It takes the place the message's action bar has once it is read, so
 * no state changes the height of the row.
 */
const PendingSteerActions = memo<PendingSteerActionsProps>(
  ({ busy, caption, onDelete, onEdit, onSendNow, state }) => {
    const { t } = useTranslation('chat');

    return (
      <Flexbox horizontal align={'center'} gap={6}>
        {state === 'stopping' && (
          <>
            <Icon
              spin
              color={cssVar.colorTextDescription}
              icon={LoaderCircle}
              size={ICON_SIZE.xs}
            />
            <span {...stylex.props(styles.hint)}>{t('pendingSteer.stopping')}</span>
          </>
        )}
        {state === 'waiting' && (
          <>
            {onEdit && onDelete && (
              <div {...stylex.props(revealStyles.menubar, styles.actions)}>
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
