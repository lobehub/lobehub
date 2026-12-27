'use client';

import { Flexbox } from '@lobehub/ui';
import { type PropsWithChildren } from 'react';

import { densityVars } from '@/styles/densityVars';

// Avoid :has() here. Each PDF text span would invalidate the portal during text measurement.
const Body = ({ children, isArtifact }: PropsWithChildren<{ isArtifact: boolean }>) => (
  <Flexbox
    className="portal-body"
    height={'100%'}
    width={'100%'}
    style={{
      flex: 1,
      height: 0,
      overflow: isArtifact ? 'hidden' : undefined,
      paddingBlockEnd: isArtifact ? densityVars.contentGap : undefined,
      position: 'relative',
    }}
  >
    {children}
  </Flexbox>
);

export default Body;
