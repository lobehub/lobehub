'use client';

import { Button, Center, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FileText } from 'lucide-react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { memo } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { sx } from '@/styles/sx';

const FOCUS_RING = {
  outlineWidth: { 'default': null, ':focus-visible': '2px' },
  outlineStyle: { 'default': null, ':focus-visible': 'solid' },
  outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
  outlineOffset: { 'default': null, ':focus-visible': '2px' },
} as const;

const styles = stylex.create({
  actionable: {
    cursor: 'pointer',
    ...FOCUS_RING,
  },
  avatar: {
    flex: 'none',
    alignSelf: 'stretch',
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  // A settled or in-flight secondary state (Undone, Rolling back, Conflict) is status, not a control.
  statusLabel: {
    display: 'flex',
    alignItems: 'center',
    height: '24px',
    paddingInline: '8px',
    fontSize: '12px',
    lineHeight: 1,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  container: {
    overflow: 'hidden',
    width: '100%',
    height: '64px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  // Hovering the open target tints the whole card, including the actions column beside it.
  // The translucent fill is layered over colorBgContainer (as a gradient) instead of replacing
  // it, so the hover stays a step lighter than the resting card in dark mode too.
  containerOpenable: {
    backgroundImage: {
      'default': 'none',
      ':has([data-portal-resource-trigger]:hover)': `linear-gradient(${cssVar.colorFillQuaternary}, ${cssVar.colorFillQuaternary})`,
    },
  },
  content: { overflow: 'hidden', minWidth: 0 },
  desc: { fontSize: '12px', lineHeight: 1.3, color: cssVar.colorTextTertiary },
  title: { fontWeight: 500, lineHeight: 1.35 },
  trigger: { overflow: 'hidden', minWidth: 0, height: '100%' },
});

export interface PortalResourceCardProps {
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  onOpen?: () => void;
  onSecondaryAction?: () => void;
  openLabel?: ReactNode;
  secondaryAction?: ReactNode;
  secondaryActionLabel?: ReactNode;
  title: ReactNode;
  tooltip?: ReactNode;
}

const PortalResourceCard = memo<PortalResourceCardProps>(
  ({
    className,
    description,
    icon,
    openLabel,
    secondaryAction,
    secondaryActionLabel,
    title,
    tooltip,
    onOpen,
    onSecondaryAction,
  }) => {
    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!onOpen) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;

      event.preventDefault();
      onOpen();
    };
    const showOpen = Boolean(onOpen && openLabel);
    const hasSecondary = Boolean(secondaryAction || secondaryActionLabel);
    const handleSecondaryActionClick = (event: MouseEvent<HTMLElement>) => {
      event.stopPropagation();
      onSecondaryAction?.();
    };

    // Mirrors the inline artifact card shell, while keeping portal-open behavior owned by callers.
    const card = (
      <Flexbox
        horizontal
        align={'center'}
        {...sx(styles.container, onOpen && styles.containerOpenable, className)}
      >
        <Flexbox
          horizontal
          align={'center'}
          {...stylex.props(styles.trigger, onOpen && styles.actionable)}
          data-portal-resource-trigger={onOpen ? '' : undefined}
          flex={1}
          role={onOpen ? 'button' : undefined}
          tabIndex={onOpen ? 0 : undefined}
          onClick={onOpen}
          onKeyDown={onOpen ? handleKeyDown : undefined}
        >
          <Center horizontal {...stylex.props(styles.avatar)} width={64}>
            {icon ?? <Icon icon={FileText} size={ICON_DISPLAY_SIZE.xs} />}
          </Center>
          <Flexbox {...stylex.props(styles.content)} flex={1} gap={4} paddingInline={12}>
            <Text ellipsis {...stylex.props(styles.title)}>
              {title}
            </Text>
            {description && (
              <Text ellipsis {...stylex.props(styles.desc)}>
                {description}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        {(hasSecondary || showOpen) && (
          <Flexbox
            horizontal
            align={'center'}
            flex={'none'}
            gap={4}
            style={{ paddingInlineEnd: 12 }}
          >
            {secondaryAction ??
              (secondaryActionLabel &&
                (onSecondaryAction ? (
                  <Button size={'small'} type={'text'} onClick={handleSecondaryActionClick}>
                    {secondaryActionLabel}
                  </Button>
                ) : (
                  <div {...stylex.props(styles.statusLabel)}>{secondaryActionLabel}</div>
                )))}
            {/* The primary CTA sits last, on the right. The row is already the keyboard and
                screen-reader entry for opening, so this copy stays out of the tab order. */}
            {showOpen && (
              <Button aria-hidden size={'small'} tabIndex={-1} type={'primary'} onClick={onOpen}>
                {openLabel}
              </Button>
            )}
          </Flexbox>
        )}
      </Flexbox>
    );

    return tooltip ? (
      <Tooltip placement={'topLeft'} title={tooltip}>
        {card}
      </Tooltip>
    ) : (
      card
    );
  },
);

PortalResourceCard.displayName = 'PortalResourceCard';

export default PortalResourceCard;
