'use client';

import '@lobehub/ui/theme.css';
import '@lobehub/ui/global.css';
import '@lobehub/ui/style.css';
import '@/styles/global.css';

import {
  ConfigProvider,
  ModalHost,
  type NeutralColors,
  type PrimaryColors,
  setLobeTheme,
  ToastHost,
  TooltipGroup,
} from '@lobehub/ui';
import type { i18n } from 'i18next';
import { domMax, LazyMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';

import { LOBE_THEME_NEUTRAL_COLOR, LOBE_THEME_PRIMARY_COLOR } from '@/const/theme';

const readCookie = (name: string) =>
  document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${name}=`))
    ?.slice(name.length + 1) || undefined;

// The main window mirrors its theme colours into these cookies; reading them keeps this window
// from loading the user store just to match the accent.
export const applyStoredThemeColors = () => {
  setLobeTheme({
    neutralColor: readCookie(LOBE_THEME_NEUTRAL_COLOR) as NeutralColors | undefined,
    primaryColor: readCookie(LOBE_THEME_PRIMARY_COLOR) as PrimaryColors | undefined,
  });
};

interface StreamWindowProviderProps {
  children: ReactNode;
  i18n: i18n;
}

const StreamWindowProvider = ({ children, i18n }: StreamWindowProviderProps) => (
  <ThemeProvider
    disableTransitionOnChange
    enableSystem
    attribute="data-theme"
    defaultTheme="system"
  >
    <I18nextProvider i18n={i18n}>
      <ConfigProvider motion={m}>
        {/* `m` components only animate inside LazyMotion; without it a modal stays at its hidden first frame. */}
        <LazyMotion features={domMax}>
          <TooltipGroup layoutAnimation={false}>{children}</TooltipGroup>
          <ModalHost />
          <ToastHost />
        </LazyMotion>
      </ConfigProvider>
    </I18nextProvider>
  </ThemeProvider>
);

export default StreamWindowProvider;
