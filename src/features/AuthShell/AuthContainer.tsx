'use client';

import { BRANDING_NAME } from '@lobechat/business-const';
import { Divider, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { type FC, type PropsWithChildren } from 'react';
import { useLocation } from 'react-router';

import { ProductLogo } from '@/components/Branding';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { useIsDark } from '@/hooks/useIsDark';
import { findAppSignInForAuthPage } from '@/utils/oidcAppSignIn';

import AuthFooterLinks from './AuthFooterLinks';
import AuthLangButton from './AuthLangButton';
import AuthThemeButton from './AuthThemeButton';
import { styles } from './style';

const AuthContainer: FC<PropsWithChildren> = ({ children }) => {
  const isDarkMode = useIsDark();
  const { pathname, search } = useLocation();
  // Pages of an app's own sign-in flow carry the app's icon; its home is not LobeHub's, so
  // the icon links nowhere.
  const app = findAppSignInForAuthPage(pathname, search);

  return (
    <Flexbox
      className={stylex.props(styles.outerContainer).className}
      height={'100%'}
      width={'100%'}
    >
      <Flexbox
        height={'100%'}
        width={'100%'}
        className={
          stylex.props(isDarkMode ? styles.innerContainerDark : styles.innerContainerLight)
            .className
        }
      >
        <Flexbox horizontal align={'center'} padding={16} width={'100%'}>
          {app?.logoUrl ? (
            <img
              alt={app.appName}
              height={ICON_DISPLAY_SIZE.md}
              src={app.logoUrl}
              width={ICON_DISPLAY_SIZE.md}
            />
          ) : (
            <a aria-label={BRANDING_NAME} href={'/'} style={{ display: 'inline-flex' }}>
              <ProductLogo size={ICON_DISPLAY_SIZE.md} />
            </a>
          )}
        </Flexbox>
        {/*
         * The card clips its overflow to keep the rounded frame, so the content area must scroll
         * on its own: on a short screen (an OAuth consent with many scopes on a phone) a centered
         * box would push the action buttons past the frame where nothing can reach them.
         * Auto margins center short pages and let tall ones scroll from the top.
         */}
        <Flexbox flex={1} padding={16} style={{ minHeight: 0, overflowY: 'auto' }} width={'100%'}>
          <Flexbox align={'center'} style={{ marginBlock: 'auto' }} width={'100%'}>
            {children}
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} justify={'space-between'} padding={16} width={'100%'}>
          <Flexbox horizontal align={'center'}>
            <AuthLangButton />
            <Divider orientation={'vertical'} style={{ height: 24, marginInline: 8 }} />
            <AuthThemeButton size={18} />
          </Flexbox>
          <AuthFooterLinks />
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};

export default AuthContainer;
