'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BROWSER_MCP_TOOL_NAMES,
  type BrowserMcpApi,
  browserMcpLabelFallback,
  browserMcpLabelKey,
  isBrowserMcpApiName,
  parseBrowserMcpApi,
} from './browserMcpLabels';

interface BrowserMcpArgs {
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
const CODE_APIS = new Set<BrowserMcpApi>(['click', 'closeTab', 'press', 'switchTab']);

/** Lead with the host — `https://` is noise and eats the row's width. */
const stripProtocol = (url: string): string => url.replace(/^https?:\/\//i, '');

/** Arrow + distance reads in any locale, unlike "Scrolled down 500px". */
const formatScroll = ({ dx, dy }: BrowserMcpArgs): string => {
  const parts: string[] = [];
  if (typeof dy === 'number' && dy !== 0) parts.push(`${dy > 0 ? '↓' : '↑'} ${Math.abs(dy)}px`);
  if (typeof dx === 'number' && dx !== 0) parts.push(`${dx > 0 ? '→' : '←'} ${Math.abs(dx)}px`);
  return parts.join('  ');
};

/**
 * The one detail worth putting on the collapsed row. Screenshot / snapshot /
 * readPage take no arguments — their label already says everything, so they get
 * no subject rather than an empty one.
 */
const getChipValue = (api: BrowserMcpApi, args: BrowserMcpArgs): string => {
  switch (api) {
    case 'navigate': {
      return args.url ? stripProtocol(args.url.trim()) : '';
    }
    case 'click': {
      if (args.ref) return args.ref;
      const { x, y } = args;
      return typeof x === 'number' && typeof y === 'number' ? `(${x}, ${y})` : '';
    }
    case 'fill': {
      return args.text?.trim() || args.ref || '';
    }
    case 'press': {
      return args.key || '';
    }
    case 'scroll': {
      return formatScroll(args);
    }
    case 'switchTab':
    case 'closeTab': {
      return args.tabId || '';
    }
    case 'setViewport': {
      const { height, width } = args;
      return typeof width === 'number' && typeof height === 'number' ? `${width}×${height}` : '';
    }
    default: {
      return '';
    }
  }
};

/**
 * One inspector for every `mcp__lobe_cc__browser_*` call. Without it the row
 * falls back to the raw wire name (`claude-code > mcp__lobe_cc__browser_navigate`),
 * which reads like an internal identifier rather than "the agent opened a page".
 */
const BrowserMcpInspector = memo<BuiltinInspectorProps<BrowserMcpArgs>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('chat');
    const api = parseBrowserMcpApi(apiName);
    if (!api) return null;

    const isRunning = isArgumentsStreaming || isLoading;
    const label = t(browserMcpLabelKey(api, isRunning) as any, {
      defaultValue: browserMcpLabelFallback(api, isRunning),
    });
    const value = getChipValue(api, args || partialArgs || {});

    return (
      <InspectorRow active={isRunning} code={CODE_APIS.has(api)} subject={value} title={label} />
    );
  },
);

BrowserMcpInspector.displayName = 'ClaudeCodeBrowserMcpInspector';

// `BuiltinInspector` is generic over its args; the registry only ever hands it
// the parsed args of the call it's keyed under (same cast as `LinearRender`).
const Inspector = BrowserMcpInspector as unknown as BuiltinInspector;

const FixedBrowserMcpInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  BROWSER_MCP_TOOL_NAMES.map((tool) => [tool, Inspector]),
);

// Proxy-guarded like the Linear map so a tool added to the desktop's MCP server
// without a matching entry here still resolves (rather than silently falling
// back to the raw wire name).
export const BrowserMcpInspectors: Record<string, BuiltinInspector> = new Proxy(
  FixedBrowserMcpInspectors,
  {
    get: (target, prop) => {
      if (typeof prop !== 'string') return undefined;
      return target[prop] || (isBrowserMcpApiName(prop) ? Inspector : undefined);
    },
  },
);
