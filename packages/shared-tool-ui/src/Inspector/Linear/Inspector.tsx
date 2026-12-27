'use client';

import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import * as stylex from '@stylexjs/stylex';
import { CornerLeftUp } from 'lucide-react';
import { memo } from 'react';

import { InspectorRow } from '../../components/InspectorRow';
import { capitalize, type ParsedTool, parseToolName } from './labels';

const styles = stylex.create({
  figure: { display: 'inline-flex', gap: '4px', alignItems: 'center' },
});

const LinearLogomark = memo<{ size?: number | string }>(({ size = '1em' }) => (
  <svg
    aria-label="Linear"
    height={size}
    role="img"
    viewBox="0 0 100 100"
    width={size}
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857l36.5217 36.5208c.6889.6892.0915 1.8191-.857 1.5962C20.0696 93.4248 6.4263 79.7822 1.22541 61.5228ZM.00189 46.8083c-.034026.4081.115306.8067.405562 1.0969l51.683 51.683c.2903.2903.6888.4396 1.0969.4056 2.0035-.16708 3.9669-.49328 5.8741-.96868.7361-.18352.9961-1.0903.4607-1.6256L2.5907 40.4732c-.5353-.5354-1.4421-.2754-1.6256.4607-.475415 1.9072-.801574 3.8706-.968613 5.8744ZM4.21462 29.7355c-.16002.3549-.08227.7719.19288 1.047L69.2174 95.5901c.275.2752.6921.353 1.047.193 1.4913-.6716 2.9332-1.43 4.3197-2.275.5025-.3061.5856-1.0023.1674-1.4205L8.31112 25.279c-.41817-.4181-1.11435-.3349-1.42044.1675-.84572 1.3873-1.60473 2.8284-2.27606 4.319ZM12.6963 18.6088c-.3683-.3684-.3923-.9577-.0469-1.3489C21.7846 6.9544 35.1342 0 50 0c27.6142 0 50 22.3858 50 50 0 14.8669-6.9544 28.2155-17.2598 37.3499-.3912.3461-.9805.3214-1.349-.0469L12.6963 18.6088Z"
      fill="currentColor"
    />
  </svg>
));
LinearLogomark.displayName = 'LinearLogomark';

const labelFor = (parsed: ParsedTool, args: Record<string, unknown> | undefined): string => {
  const { verb, noun } = parsed;
  switch (verb) {
    case 'save': {
      const hasId = typeof args?.id === 'string' && (args.id as string).length > 0;
      return `${hasId ? 'Update' : 'Create'} ${noun}`;
    }
    case 'extract': {
      return 'Extract images';
    }
    case 'prepare': {
      return 'Prepare attachment upload';
    }
    case 'search': {
      return 'Search docs';
    }
    case 'other': {
      return capitalize(noun);
    }
    default: {
      return `${capitalize(verb)} ${noun}`;
    }
  }
};

const truncate = (value: string, max = 80): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const stringArg = (args: Record<string, unknown> | undefined, key: string): string | undefined => {
  const value = args?.[key];
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number') return String(value);
  return undefined;
};

const PRIORITY_LABEL: Record<number, string> = {
  0: 'None',
  1: 'Urgent',
  2: 'High',
  3: 'Medium',
  4: 'Low',
};

const ParentFigure = memo<{ id: string }>(({ id }) => (
  <span {...stylex.props(styles.figure)} title={`parent: ${id}`}>
    <CornerLeftUp size="1em" />
    {id}
  </span>
));
ParentFigure.displayName = 'LinearParentFigure';

interface Chip {
  value: string;
}

interface ChipResult {
  parentId?: string;
  primary: Chip | null;
}

const pickPrimaryChip = (parsed: ParsedTool, args: Record<string, unknown>): Chip | null => {
  const { verb } = parsed;

  // Hard cap the text so very long bodies/queries don't push the rest of the
  // inspector row off-screen; CSS ellipsis was unreliable at deep flex nesting.
  const PRIMARY_MAX = 60;
  const FILTER_MAX = 40;

  if (verb === 'search') {
    const query = stringArg(args, 'query');
    return query ? { value: truncate(query, PRIMARY_MAX) } : null;
  }

  if (verb === 'get' || verb === 'delete') {
    const id = stringArg(args, 'id');
    if (id) return { value: id };
  }

  if (verb === 'save' || verb === 'create') {
    const id = stringArg(args, 'id');
    if (id) return { value: id };
    const title = stringArg(args, 'title') ?? stringArg(args, 'name') ?? stringArg(args, 'body');
    if (title) return { value: truncate(title, PRIMARY_MAX) };
  }

  if (verb === 'list') {
    const query = stringArg(args, 'query');
    if (query) return { value: truncate(query, PRIMARY_MAX) };

    const filterKeys = ['team', 'project', 'assignee', 'state', 'cycle', 'parentId', 'label'];
    for (const key of filterKeys) {
      const value = stringArg(args, key);
      if (value) {
        return { value: truncate(value, FILTER_MAX) };
      }
    }
    if (typeof args.priority === 'number') {
      return { value: PRIORITY_LABEL[args.priority as number] ?? String(args.priority) };
    }
  }

  for (const value of Object.values(args)) {
    if (typeof value === 'string' && value.length > 0) {
      return { value: truncate(value, PRIMARY_MAX) };
    }
  }
  return null;
};

const pickChip = (parsed: ParsedTool, args: Record<string, unknown> | undefined): ChipResult => {
  if (!args) return { primary: null };
  const primary = pickPrimaryChip(parsed, args);
  const parentId = stringArg(args, 'parentId');
  // Skip the parent when parentId is already the subject
  // (avoid duplicating the same identifier on the row).
  const showParent = parentId && primary?.value !== parentId;
  return { parentId: showParent ? parentId : undefined, primary };
};

const LinearInspectorImpl = memo<BuiltinInspectorProps<Record<string, unknown>>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const effectiveArgs = args ?? partialArgs;
    const parsed = parseToolName(apiName);
    const label = labelFor(parsed, effectiveArgs);
    const { primary, parentId } = pickChip(parsed, effectiveArgs);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        icon={<LinearLogomark />}
        meta={parentId && <ParentFigure id={parentId} />}
        subject={primary?.value}
        title={label}
      />
    );
  },
);
LinearInspectorImpl.displayName = 'LinearInspector';

export const LinearInspector = LinearInspectorImpl as unknown as BuiltinInspector;
