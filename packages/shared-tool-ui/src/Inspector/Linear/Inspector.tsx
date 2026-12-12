'use client';

import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CornerLeftUp } from 'lucide-react';
import { memo } from 'react';

import { inspectorTextStyles, shinyTextStyles } from '../../styles';
import { capitalize, type ParsedTool, parseToolName } from './labels';

const styles = stylex.create({
  chip: {
    overflow: 'hidden',
    display: 'inline-flex',
    flexShrink: 1,
    alignItems: 'stretch',
    minWidth: '0',
    marginInlineStart: '6px',
    borderRadius: '999px',
    fontSize: '12px',
    lineHeight: '18px',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  chipAction: {
    flexShrink: 0,
    paddingBlock: '2px',
    paddingInline: '10px',
    color: cssVar.colorText,
  },
  chipDivider: {
    flexShrink: 0,
    alignSelf: 'stretch',
    width: '1px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  chipIcon: { flexShrink: 0, color: cssVar.colorTextDescription },
  chipKey: { color: cssVar.colorTextDescription },
  chipValue: {
    overflow: 'hidden',
    display: 'inline-flex',
    flexShrink: 1,
    gap: '4px',
    alignItems: 'center',
    minWidth: '0',
    paddingBlock: '2px',
    paddingInline: '10px',
    fontFamily: cssVar.fontFamilyCode,
    color: cssVar.colorText,
  },
  chipValueText: {
    overflow: 'hidden',
    minWidth: '0',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  icon: { flexShrink: 0, marginInlineEnd: '6px', color: cssVar.colorTextDescription },
  parentBadge: {
    display: 'inline-flex',
    flexShrink: 0,
    gap: '4px',
    alignItems: 'center',
    marginInlineStart: '6px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: '999px',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  parentBadgeIcon: { flexShrink: 0, color: cssVar.colorTextDescription },
  productPrefix: {
    flexShrink: 0,
    marginInlineEnd: '2px',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  root: { fontSize: '13px' },
});

const LinearLogomark = memo<{ size?: number | string }>(({ size = '1em' }) => (
  <svg
    aria-hidden="true"
    {...stylex.props(styles.icon)}
    height={size}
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

interface Chip {
  iconType?: 'parent';
  key?: string;
  value: string;
}

interface ChipResult {
  parentId?: string;
  primary: Chip | null;
}

const pickPrimaryChip = (parsed: ParsedTool, args: Record<string, unknown>): Chip | null => {
  const { verb } = parsed;

  // Hard cap chip text so very long bodies/queries don't push the rest of the
  // inspector row off-screen; CSS ellipsis was unreliable at deep flex nesting.
  const PRIMARY_MAX = 60;
  const FILTER_MAX = 40;

  if (verb === 'search') {
    const query = stringArg(args, 'query');
    return query ? { value: truncate(query, PRIMARY_MAX) } : null;
  }

  if (verb === 'get' || verb === 'delete') {
    const id = stringArg(args, 'id');
    if (id) return { key: 'id', value: id };
  }

  if (verb === 'save' || verb === 'create') {
    const id = stringArg(args, 'id');
    if (id) return { key: 'id', value: id };
    const title = stringArg(args, 'title') ?? stringArg(args, 'name') ?? stringArg(args, 'body');
    if (title) return { value: truncate(title, PRIMARY_MAX) };
  }

  if (verb === 'list') {
    const query = stringArg(args, 'query');
    if (query) return { key: 'query', value: truncate(query, PRIMARY_MAX) };

    const filterKeys = ['team', 'project', 'assignee', 'state', 'cycle', 'parentId', 'label'];
    for (const key of filterKeys) {
      const value = stringArg(args, key);
      if (value) {
        return key === 'parentId'
          ? { iconType: 'parent', value }
          : { key, value: truncate(value, FILTER_MAX) };
      }
    }
    if (typeof args.priority === 'number') {
      return {
        key: 'priority',
        value: PRIORITY_LABEL[args.priority as number] ?? String(args.priority),
      };
    }
  }

  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' && value.length > 0) {
      return { key, value: truncate(value, PRIMARY_MAX) };
    }
  }
  return null;
};

const pickChip = (parsed: ParsedTool, args: Record<string, unknown> | undefined): ChipResult => {
  if (!args) return { primary: null };
  const primary = pickPrimaryChip(parsed, args);
  const parentId = stringArg(args, 'parentId');
  // Skip the secondary badge when parentId is already the primary chip value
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
      <div className={cx(inspectorTextStyles.root, stylex.props(styles.root).className)}>
        <LinearLogomark />
        <span
          className={cx(
            stylex.props(styles.productPrefix).className,
            (isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText,
          )}
        >
          Linear
        </span>
        <span {...stylex.props(styles.chip)}>
          <span {...stylex.props(styles.chipAction)}>{label}</span>
          {primary && (
            <>
              <span {...stylex.props(styles.chipDivider)} />
              <span {...stylex.props(styles.chipValue)}>
                {primary.iconType === 'parent' ? (
                  <CornerLeftUp className={stylex.props(styles.chipIcon).className} size="1em" />
                ) : (
                  primary.key && <span {...stylex.props(styles.chipKey)}>{primary.key}:</span>
                )}
                <span {...stylex.props(styles.chipValueText)}>{primary.value}</span>
              </span>
            </>
          )}
        </span>
        {parentId && (
          <span {...stylex.props(styles.parentBadge)} title={`parent: ${parentId}`}>
            <CornerLeftUp className={stylex.props(styles.parentBadgeIcon).className} size="1em" />
            <span>{parentId}</span>
          </span>
        )}
      </div>
    );
  },
);
LinearInspectorImpl.displayName = 'LinearInspector';

export const LinearInspector = LinearInspectorImpl as unknown as BuiltinInspector;
