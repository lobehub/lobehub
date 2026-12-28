'use client';

import { cssVar, Flexbox } from '@lobehub/ui';
import { type FC, type PropsWithChildren } from 'react';

const Container: FC<PropsWithChildren> = ({ children }) => (
  <Flexbox
    flex={1}
    style={{
      background: cssVar.colorBgContainerSecondary,
      overflowY: 'auto',
      position: 'relative',
    }}
  >
    {children}
  </Flexbox>
);

export default Container;
