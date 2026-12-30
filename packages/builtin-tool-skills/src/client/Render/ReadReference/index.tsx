'use client';

import {
  ToolResult,
  ToolResultCode,
  ToolResultEmpty,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import { type BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ReadReferenceParams, ReadReferenceState } from '../../../types';

const getFileExtension = (path: string): string => {
  const parts = path.split('.');
  return parts.length > 1 ? parts.pop()?.toLowerCase() || 'text' : 'text';
};

const languageMap: Record<string, string> = {
  css: 'css',
  go: 'go',
  html: 'html',
  java: 'java',
  js: 'javascript',
  json: 'json',
  jsx: 'jsx',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  scss: 'scss',
  sh: 'bash',
  sql: 'sql',
  ts: 'typescript',
  tsx: 'tsx',
  xml: 'xml',
  xsd: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
};

const getLanguage = (ext: string): string => languageMap[ext] || 'text';

const formatSize = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const ReadReference = memo<BuiltinRenderProps<ReadReferenceParams, ReadReferenceState>>(
  ({ content, pluginState }) => {
    const { encoding, fullPath, path, size } = pluginState || {};

    if (!path || !content) return null;

    const ext = getFileExtension(path);
    const label = [fullPath || path, size && formatSize(size)].filter(Boolean).join(' · ');

    if (encoding === 'base64')
      return (
        <ToolResult>
          <ToolResultEmpty>{label}</ToolResultEmpty>
        </ToolResult>
      );

    return (
      <ToolResult>
        {ext === 'md' || ext === 'markdown' ? (
          <ToolResultText label={label}>{content}</ToolResultText>
        ) : (
          <ToolResultCode label={label} language={getLanguage(ext)}>
            {content}
          </ToolResultCode>
        )}
      </ToolResult>
    );
  },
);

ReadReference.displayName = 'ReadReference';

export default ReadReference;
