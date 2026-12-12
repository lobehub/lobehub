'use client';

import { Flexbox } from '@lobehub/ui';
import { type FC, type PropsWithChildren, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router';

import { ProviderSettingsBanner } from '@/business/client/features/ProviderSettingsBanner';
import NavHeader from '@/features/NavHeader';
import SettingContainer from '@/features/Setting/SettingContainer';

const Container: FC<PropsWithChildren> = ({ children }) => {
  // This layout outlives a provider switch, so its scroll box keeps whatever
  // offset the previous provider was left at and the next one opens partway
  // down the page. Keyed on pathname rather than the route param: `:providerId`
  // is matched by the child route, so it is not visible from this layout.
  const { pathname } = useLocation();
  const scrollRef = useRef<HTMLElement>(null);

  // Before paint, so switching providers never flashes the old offset.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [pathname]);

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader />
      <SettingContainer
        maxWidth={1024}
        paddingBlock={'24px 128px'}
        paddingInline={24}
        ref={scrollRef}
        style={{
          minHeight: '100%',
        }}
      >
        {/* Above the provider grid and every provider's detail page alike. */}
        <ProviderSettingsBanner />
        {children}
      </SettingContainer>
    </Flexbox>
  );
};
export default Container;
