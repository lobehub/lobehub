'use client';

import { ICON_DISPLAY_SIZE } from '@lobechat/const/iconSize';
import { Codex } from '@lobehub/icons';
import { Flexbox, Text } from '@lobehub/ui';
import { Surface } from '@lobehub/ui/dashboard';
import * as stylex from '@stylexjs/stylex';
import { type ReactNode } from 'react';

const styles = stylex.create({
  actions: { flex: 'none' },
  row: { paddingBlock: '12px', paddingInline: '16px' },
  text: { flexGrow: '1', flexShrink: '1', flexBasis: '0', minWidth: 0 },
});

// The dark Surface is translucent, and above the chat input this card floats over messages.
const solid = { backgroundColor: 'var(--lobe-surface-bg-solid)' };

interface CodexLoginCardProps {
  actions?: ReactNode;
  description: ReactNode;
  title: ReactNode;
}

/** The Codex login as one card: what its state is, and what to do about it. */
const CodexLoginCard = ({ actions, description, title }: CodexLoginCardProps) => (
  <Surface padded={false} style={solid}>
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.row)}>
      <Codex.Avatar size={ICON_DISPLAY_SIZE.md} />
      <Flexbox gap={2} {...stylex.props(styles.text)}>
        <Text weight={500}>{title}</Text>
        <Text fontSize={13} type={'secondary'}>
          {description}
        </Text>
      </Flexbox>
      {actions && (
        <Flexbox horizontal gap={8} {...stylex.props(styles.actions)}>
          {actions}
        </Flexbox>
      )}
    </Flexbox>
  </Surface>
);

export default CodexLoginCard;
