'use client';

import { Flexbox } from '@lobehub/ui';
import { Outlet } from 'react-router';

/**
 * Frame of the memory pages inside Settings; each page draws its own header and
 * scroll. It draws no chrome, so the route skeletons keep their `page` chrome
 * and paint the header row the page paints next.
 */
const MemorySectionLayout = () => (
  <Flexbox flex={1} height={'100%'} style={{ overflow: 'hidden', position: 'relative' }}>
    <Outlet />
  </Flexbox>
);

export default MemorySectionLayout;
