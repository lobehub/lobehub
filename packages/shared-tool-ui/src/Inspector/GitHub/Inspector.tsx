'use client';

import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import * as stylex from '@stylexjs/stylex';
import { GitBranch } from 'lucide-react';
import { memo } from 'react';

import { InspectorRow } from '../../components/InspectorRow';
import { parseGitHubToolName, staticGitHubLabelFor } from './labels';

const styles = stylex.create({
  figure: { display: 'inline-flex', gap: '4px', alignItems: 'center', minWidth: '0' },
  figureText: {
    overflow: 'hidden',
    maxWidth: '220px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const GitHubMark = memo<{ size?: number | string }>(({ size = '1em' }) => (
  <svg
    aria-label="GitHub"
    height={size}
    role="img"
    viewBox="0 0 98 96"
    width={size}
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M48.9 0C21.9 0 0 22 0 49.1c0 21.7 14 40.1 33.5 46.6 2.4.5 3.3-1.1 3.3-2.4 0-1.2-.1-5.2-.1-9.4-13.6 3-16.5-5.8-16.5-5.8-2.2-5.7-5.4-7.2-5.4-7.2-4.5-3.1.3-3 .3-3 4.9.3 7.5 5.1 7.5 5.1 4.4 7.5 11.5 5.3 14.3 4.1.4-3.2 1.7-5.3 3.1-6.6-10.9-1.2-22.3-5.5-22.3-24.3 0-5.4 1.9-9.8 5.1-13.2-.5-1.2-2.2-6.3.5-13 0 0 4.1-1.3 13.5 5 3.9-1.1 8.1-1.6 12.2-1.6s8.3.5 12.2 1.6c9.4-6.4 13.5-5 13.5-5 2.7 6.7 1 11.8.5 13 3.2 3.4 5.1 7.8 5.1 13.2 0 18.9-11.5 23.1-22.4 24.3 1.8 1.6 3.3 4.6 3.3 9.3 0 6.7-.1 12.1-.1 13.8 0 1.3.9 2.9 3.4 2.4C84 89.2 98 70.8 98 49.1 97.9 22 75.9 0 48.9 0Z"
      fill="currentColor"
    />
  </svg>
));
GitHubMark.displayName = 'GitHubMark';

const BranchFigure = memo<{ value: string }>(({ value }) => (
  <span {...stylex.props(styles.figure)} title={value}>
    <GitBranch size="1em" />
    <span {...stylex.props(styles.figureText)}>{value}</span>
  </span>
));
BranchFigure.displayName = 'GitHubBranchFigure';

interface Chip {
  value: string;
}

interface ChipResult {
  branch?: string;
  primary: Chip | null;
}

const truncate = (value: string, max = 80): string =>
  value.length > max ? `${value.slice(0, max - 1)}...` : value;

const readString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object' && value && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ['full_name', 'name', 'login', 'id']) {
      const nested = readString(record[key]);
      if (nested) return nested;
    }
  }
};

const stringArg = (args: Record<string, unknown> | undefined, key: string): string | undefined =>
  readString(args?.[key]);

const pickRepo = (args: Record<string, unknown> | undefined): string | undefined => {
  if (!args) return;

  const direct =
    stringArg(args, 'repository_full_name') ||
    stringArg(args, 'full_name') ||
    stringArg(args, 'repository') ||
    stringArg(args, 'repo');
  if (direct) return direct;

  const owner = stringArg(args, 'owner');
  const name = stringArg(args, 'name');
  return owner && name ? `${owner}/${name}` : undefined;
};

const pickNumber = (args: Record<string, unknown> | undefined): string | undefined =>
  stringArg(args, 'pull_number') ||
  stringArg(args, 'pullNumber') ||
  stringArg(args, 'issue_number') ||
  stringArg(args, 'issueNumber') ||
  stringArg(args, 'number');

const pickBranch = (args: Record<string, unknown> | undefined): string | undefined => {
  if (!args) return;

  const head = stringArg(args, 'head') || stringArg(args, 'head_ref');
  const base = stringArg(args, 'base') || stringArg(args, 'base_ref');
  if (head && base) return `${head} → ${base}`;

  return head || base || stringArg(args, 'branch') || stringArg(args, 'ref');
};

const pickPrimaryChip = (args: Record<string, unknown> | undefined): Chip | null => {
  if (!args) return null;

  const repo = pickRepo(args);
  if (repo) return { value: truncate(repo, 72) };

  const number = pickNumber(args);
  if (number) return { value: `#${number}` };

  const title = stringArg(args, 'title') || stringArg(args, 'subject');
  if (title) return { value: truncate(title, 72) };

  const query = stringArg(args, 'query') || stringArg(args, 'q');
  if (query) return { value: truncate(query, 72) };

  const path = stringArg(args, 'path') || stringArg(args, 'file_path');
  if (path) return { value: truncate(path, 72) };

  for (const value of Object.values(args)) {
    if (typeof value === 'string' && value.length > 0) {
      return { value: truncate(value, 72) };
    }
  }

  return null;
};

const pickChip = (args: Record<string, unknown> | undefined): ChipResult => ({
  branch: pickBranch(args),
  primary: pickPrimaryChip(args),
});

const GitHubInspectorImpl = memo<BuiltinInspectorProps<Record<string, unknown>>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const effectiveArgs = args ?? partialArgs;
    const label = staticGitHubLabelFor(parseGitHubToolName(apiName));
    const { branch, primary } = pickChip(effectiveArgs);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        icon={<GitHubMark />}
        meta={branch && <BranchFigure value={branch} />}
        subject={primary?.value}
        title={label}
      />
    );
  },
);
GitHubInspectorImpl.displayName = 'GitHubInspector';

export const GitHubInspector = GitHubInspectorImpl as unknown as BuiltinInspector;
