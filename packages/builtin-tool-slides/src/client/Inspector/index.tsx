'use client';

import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { inspectorTextStyles, shinyTextStyles } from '@/styles';

import {
  SlidesApiName,
  type SlidesApiNameType,
  SlidesIdentifier,
  type SlidesWriteState,
} from '../../types';

const styles = stylex.create({
  subject: {
    color: cssVar.colorTextSecondary,
    flexShrink: 1,
    marginInlineStart: 6,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

type Props = BuiltinInspectorProps<{ summary?: string; title?: string }, SlidesWriteState>;

const createInspector = (apiName: SlidesApiNameType) => {
  const Inspector = ({
    args,
    isArgumentsStreaming,
    isLoading,
    partialArgs,
    pluginState,
  }: Props) => {
    const { t } = useTranslation('plugin');
    const { summary, title } = { ...partialArgs, ...args };
    const subject = summary ?? pluginState?.title ?? title;

    return (
      <div className={inspectorTextStyles.root}>
        <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
          {t(`builtins.${SlidesIdentifier}.apiName.${apiName}`)}
        </span>
        {subject && <span {...stylex.props(styles.subject)}>{subject}</span>}
      </div>
    );
  };
  Inspector.displayName = `Slides${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export const SlidesInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(SlidesApiName).map((apiName) => [apiName, createInspector(apiName)]),
);
