'use client';

import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LayersIcon, ServerCogIcon } from 'lucide-react';
import { memo } from 'react';

import { usePoolRoutedLabel } from '@/features/AgentDevicePool/usePoolRoutedLabel';

const styles = stylex.create({
  chip: {
    cursor: 'default',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '4px',
    borderRadius: '4px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
  },
  label: {
    overflow: 'hidden',
    maxWidth: '160px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

/**
 * The execution chip of an agent bound to a pool: its runs pick their device
 * when they start, so the composer names the pool instead of offering a device.
 */
const PoolRoutedChip = memo<{ agencyConfig: LobeAgentAgencyConfig | undefined }>(
  ({ agencyConfig }) => {
    const routed = usePoolRoutedLabel(agencyConfig);
    if (!routed) return null;

    return (
      <Tooltip title={routed.tip}>
        <div {...stylex.props(styles.chip)}>
          <Icon icon={routed.kind === 'device' ? ServerCogIcon : LayersIcon} size={14} />
          <span {...stylex.props(styles.label)}>{routed.label}</span>
        </div>
      </Tooltip>
    );
  },
);

PoolRoutedChip.displayName = 'PoolRoutedChip';

export default PoolRoutedChip;
