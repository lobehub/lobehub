'use client';

import { Center, Spin } from '@lobehub/ui';

/** Fills the slot a lazily loaded view will occupy, so the frame never goes blank. */
const DeferredFallback = () => (
  <Center height={'100%'} style={{ minHeight: 240 }} width={'100%'}>
    <Spin size="large" />
  </Center>
);

export default DeferredFallback;
