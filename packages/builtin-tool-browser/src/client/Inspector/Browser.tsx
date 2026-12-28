'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { BrowserApiNameType } from '../../types';
import { BrowserApiName, BrowserSignInApiName } from '../../types';

interface BrowserArgs {
  dx?: number;
  dy?: number;
  height?: number;
  key?: string;
  ref?: string;
  tabId?: string;
  text?: string;
  url?: string;
  width?: number;
  x?: number;
  y?: number;
}

/** What these act on is a key or an address, not prose. */
const CODE_APIS = new Set<BrowserApiNameType>([
  BrowserApiName.click,
  BrowserApiName.closeTab,
  BrowserApiName.press,
  BrowserApiName.switchTab,
]);

const stripProtocol = (url: string): string => url.replace(/^https?:\/\//i, '');

const formatScroll = ({ dx, dy }: BrowserArgs): string => {
  const parts: string[] = [];
  if (typeof dy === 'number' && dy !== 0) parts.push(`${dy > 0 ? '↓' : '↑'} ${Math.abs(dy)}px`);
  if (typeof dx === 'number' && dx !== 0) parts.push(`${dx > 0 ? '→' : '←'} ${Math.abs(dx)}px`);
  return parts.join('  ');
};

const getChipValue = (apiName: BrowserApiNameType, args: BrowserArgs): string => {
  switch (apiName) {
    case BrowserApiName.navigate:
    case BrowserSignInApiName.signIn: {
      return args.url ? stripProtocol(args.url.trim()) : '';
    }
    case BrowserApiName.click: {
      if (args.ref) return args.ref;
      return typeof args.x === 'number' && typeof args.y === 'number'
        ? `(${args.x}, ${args.y})`
        : '';
    }
    case BrowserApiName.fill: {
      return args.text?.trim() || args.ref || '';
    }
    case BrowserApiName.press: {
      return args.key || '';
    }
    case BrowserApiName.scroll: {
      return formatScroll(args);
    }
    case BrowserApiName.switchTab:
    case BrowserApiName.closeTab: {
      return args.tabId || '';
    }
    case BrowserApiName.setViewport: {
      const { height, width } = args;
      return typeof width === 'number' && typeof height === 'number' ? `${width}×${height}` : '';
    }
    default: {
      return '';
    }
  }
};

export const BrowserInspector = memo<BuiltinInspectorProps<BrowserArgs>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const browserApiName = apiName as BrowserApiNameType;
    const isRunning = isArgumentsStreaming || isLoading;
    const label = t(
      `builtins.lobe-browser.${isRunning ? 'apiNameRunning' : 'apiName'}.${browserApiName}` as any,
    );
    const value = getChipValue(browserApiName, args || partialArgs || {});

    return (
      <InspectorRow
        active={isRunning}
        code={CODE_APIS.has(browserApiName)}
        subject={value}
        title={label}
      />
    );
  },
);

BrowserInspector.displayName = 'BrowserInspector';
