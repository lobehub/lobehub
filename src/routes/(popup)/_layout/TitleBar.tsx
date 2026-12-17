'use client';

import { memo } from 'react';

import { useWatchThemeUpdate } from '@/features/Electron/system/useWatchThemeUpdate';
import WindowTitleBar, {
  type WindowTitleBarProps,
} from '@/features/Electron/titlebar/WindowTitleBar';

const PopupTitleBar = memo<WindowTitleBarProps>((props) => {
  useWatchThemeUpdate();

  return <WindowTitleBar {...props} />;
});

PopupTitleBar.displayName = 'PopupTitleBar';

export default PopupTitleBar;
