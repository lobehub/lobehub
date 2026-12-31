import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Loader2Icon, type LucideIcon } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

const styles = stylex.create({
  action: {
    cursor: { 'default': 'pointer', ':disabled': 'not-allowed' },
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    height: '28px',
    paddingInline: '8px',
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,
    fontSize: '12px',
    lineHeight: 1,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillSecondary },
    backgroundImage: 'none',
    opacity: { 'default': null, ':disabled': 0.45 },
  },
  actionActive: { color: cssVar.colorText, backgroundColor: cssVar.colorFillSecondary },
  actionIcon: { display: 'inline-flex', alignItems: 'center' },
  actionLabel: {
    whiteSpace: 'nowrap',
    display: { 'default': null, '@container (max-width: 300px)': 'none' },
  },
  toggleLabel: { display: { 'default': null, '@container (max-width: 300px)': 'none' } },
});

export const toolbarToggleClassNames = {
  itemLabel: stylex.props(styles.toggleLabel).className,
};

interface ToolbarActionButtonProps {
  active?: boolean;
  disabled?: boolean;
  icon: LucideIcon;
  label?: ReactNode;
  loading?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  title?: string;
}

export const ToolbarActionButton = memo<ToolbarActionButtonProps>(
  ({ active, disabled, icon, label, loading, onClick, title }) => {
    const button = (
      <button
        aria-label={title ?? (typeof label === 'string' ? label : undefined)}
        aria-pressed={active}
        className={stylex.props(styles.action, active && styles.actionActive).className}
        disabled={disabled || loading}
        type={'button'}
        onClick={onClick}
      >
        <Icon
          className={stylex.props(styles.actionIcon).className}
          icon={loading ? Loader2Icon : icon}
          size={ICON_SIZE.sm}
          spin={loading}
        />
        {label && <span {...stylex.props(styles.actionLabel)}>{label}</span>}
      </button>
    );

    return title ? <Tooltip title={title}>{button}</Tooltip> : button;
  },
);

ToolbarActionButton.displayName = 'ToolbarActionButton';
