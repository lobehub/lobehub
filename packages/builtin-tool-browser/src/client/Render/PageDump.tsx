'use client';

import { ToolResult, ToolResultOutput } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { BrowserReadPageState, BrowserSnapshotState } from '../../types';

type BrowserPageDumpState = BrowserReadPageState | BrowserSnapshotState;

export const PageDump = memo<BuiltinRenderProps<unknown, BrowserPageDumpState, string>>(
  ({ content, pluginState }) => {
    const pageContent =
      (pluginState && 'snapshot' in pluginState ? pluginState.snapshot : pluginState?.content) ||
      content;
    if (!pageContent) return null;

    return (
      <ToolResult>
        <ToolResultOutput>{pageContent}</ToolResultOutput>
      </ToolResult>
    );
  },
);

PageDump.displayName = 'BrowserPageDump';
