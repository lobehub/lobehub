import { ActionIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { X } from 'lucide-react';
import type { MouseEvent, MouseEventHandler, ReactNode } from 'react';
import { useCallback } from 'react';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { densityTokens } from '@/styles/density.stylex';

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  banner: {
    position: 'relative',
    zIndex: 0,

    // The queue shows only its first banner.
    display: {
      'default': 'flex',
      ':is([data-home-input-banner-queue] > [data-home-input-banner] ~ *)': 'none',
    },
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',

    minWidth: 0,
    marginBlockStart: { default: '-44px', [COMPACT]: '-36px' },
    marginBlockEnd: '-6px',
    paddingBlockStart: { default: '42px', [COMPACT]: '34px' },
    paddingBlockEnd: { default: '10px', [COMPACT]: '6px' },
    paddingInlineStart: densityTokens['--lobe-density-card-padding'],
    paddingInlineEnd: { default: '12px', [COMPACT]: '8px' },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillSecondary,
    borderRadius: { default: '20px', [COMPACT]: '16px' },

    backgroundColor: `color-mix(in srgb, ${cssVar.colorFillQuaternary} 50%, ${cssVar.colorBgContainer})`,
    backgroundImage: 'none',

    cursor: { 'default': null, ':is([data-clickable="true"])': 'pointer' },
  },
  queue: {
    display: 'contents',
  },
});

interface InputBannerProps {
  children: ReactNode;
  dismissId: string;
  dismissTitle: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
  testId: string;
}

export const InputBanner = ({
  children,
  dismissId,
  dismissTitle,
  onClick,
  testId,
}: InputBannerProps) => {
  const updateSystemStatus = useGlobalStore((state) => state.updateSystemStatus);

  const handleDismiss = useCallback(
    (event: MouseEvent) => {
      event.stopPropagation();
      const current = useGlobalStore.getState().status.dismissedBannerIds || [];
      if (current.includes(dismissId)) return;
      updateSystemStatus({ dismissedBannerIds: [...current, dismissId] });
    },
    [dismissId, updateSystemStatus],
  );

  return (
    <div
      data-home-input-banner
      data-clickable={Boolean(onClick)}
      data-testid={testId}
      onClick={onClick}
      {...stylex.props(styles.banner)}
    >
      {children}
      <ActionIcon icon={X} size={'small'} title={dismissTitle} onClick={handleDismiss} />
    </div>
  );
};

interface InputBannerSegmentProps {
  children: ReactNode;
  dismissId: string;
}

export const InputBannerSegment = ({ children, dismissId }: InputBannerSegmentProps) => {
  const dismissed = useGlobalStore(systemStatusSelectors.isBannerDismissed(dismissId));
  return dismissed ? null : children;
};

export const InputBannerQueue = ({ children }: { children: ReactNode }) => (
  <div data-home-input-banner-queue {...stylex.props(styles.queue)}>
    {children}
  </div>
);
