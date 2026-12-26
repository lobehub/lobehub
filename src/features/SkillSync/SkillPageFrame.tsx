'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

const styles = stylex.create({
  header: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    minHeight: 49,
    paddingBlock: 12,
    paddingInline: 16,
  },
});

interface SkillPageFrameProps {
  actions?: ReactNode;
  children: ReactNode;
  /** After the title: where the skill is, or its version. */
  meta?: ReactNode;
  notice?: ReactNode;
  title: string;
}

/** A skill of the Skills page, laid out like an agent's own one: a title row over its content. */
const SkillPageFrame = ({ actions, children, meta, notice, title }: SkillPageFrameProps) => (
  <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.header)}>
      <Flexbox horizontal align={'baseline'} flex={1} gap={8} style={{ minWidth: 0 }}>
        <Text ellipsis style={{ flex: 'none', maxWidth: '60%' }} weight={600}>
          {title}
        </Text>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {meta}
        </Text>
      </Flexbox>
      <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
        {actions}
      </Flexbox>
    </Flexbox>
    {notice}
    {children}
  </Flexbox>
);

SkillPageFrame.displayName = 'SkillPageFrame';

export default SkillPageFrame;
