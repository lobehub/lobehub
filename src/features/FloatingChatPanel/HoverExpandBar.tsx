'use client';

import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronUp } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

const styles = stylex.create({
  bar: {
    pointerEvents: 'auto',
    position: 'absolute',
    insetBlockEnd: '100%',
    insetInline: 0,
    transform: 'translateY(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '28px',
    paddingBlockEnd: '4px',
    opacity: 0,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    transition: 'opacity 160ms ease-out, transform 160ms ease-out',
  },
  hidden: {
    pointerEvents: 'none',
  },
  trigger: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    height: '24px',
    paddingInline: '10px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: '12px',
    fontSize: '12px',
    lineHeight: 1,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': cssVar.colorBgElevated, ':hover': cssVar.colorBgContainer },
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
    transition: 'color 160ms, border-color 160ms, background 160ms',
  },
  visible: {
    transform: 'translateY(0)',
    opacity: 1,
  },
});

export interface HoverExpandBarProps {
  bottomOffset?: number;
  onExpand: () => void;
  visible: boolean;
}

const HoverExpandBar = memo<HoverExpandBarProps>(({ bottomOffset = 0, visible, onExpand }) => {
  const { t } = useTranslation('chat');

  return (
    <div
      aria-hidden={!visible}
      data-testid="floating-chat-panel-hover-bar"
      {...sx(
        styles.bar,
        visible ? styles.visible : styles.hidden,
        bottomOffset > 0 && { insetBlockEnd: `calc(100% + ${bottomOffset}px)` },
      )}
    >
      <button
        {...stylex.props(styles.trigger)}
        data-testid="floating-chat-panel-expand-button"
        tabIndex={visible ? 0 : -1}
        type="button"
        onClick={onExpand}
      >
        <Icon icon={ChevronUp} />
        {t('floatingChatPanel.expand', { defaultValue: 'Expand' })}
      </button>
    </div>
  );
});

HoverExpandBar.displayName = 'FloatingChatPanelHoverExpandBar';

export default HoverExpandBar;
