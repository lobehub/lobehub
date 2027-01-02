'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  tile: {
    flex: '1',
    minInlineSize: 0,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: 8,
    backgroundColor: cssVar.colorFillQuaternary,
  },
});

/** One figure of the context panel, with its name above it. */
export const UsageTile = ({
  label,
  value,
  warning,
}: {
  label: string;
  value: string;
  warning?: boolean;
}) => (
  <Flexbox gap={4} {...stylex.props(styles.tile)}>
    <Text ellipsis fontSize={12} type={'secondary'}>
      {label}
    </Text>
    <Text ellipsis type={warning ? 'warning' : undefined} weight={600}>
      {value}
    </Text>
  </Flexbox>
);
