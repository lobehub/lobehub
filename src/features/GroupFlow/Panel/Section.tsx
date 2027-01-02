import { Flexbox, Text } from '@lobehub/ui';
import { memo, type ReactNode } from 'react';

/** A label with what it names below. */
const Section = memo<{ action?: ReactNode; children: ReactNode; title: ReactNode }>(
  ({ action, children, title }) => (
    <Flexbox gap={6}>
      <Flexbox horizontal align={'center'} justify={'space-between'}>
        <Text fontSize={12} type={'secondary'}>
          {title}
        </Text>
        {action}
      </Flexbox>
      {children}
    </Flexbox>
  ),
);

Section.displayName = 'GroupPanelSection';

export default Section;
