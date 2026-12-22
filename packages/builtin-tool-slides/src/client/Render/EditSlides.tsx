'use client';

import type { BuiltinRenderProps, SlideChange } from '@lobechat/types';
import { Block, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowRightIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';

import { type EditSlidesParams, SlidesIdentifier, type SlidesWriteState } from '../../types';

const VISIBLE_CHANGES = 4;

const styles = stylex.create({
  before: { color: cssVar.colorTextTertiary, textDecorationLine: 'line-through' },
  slide: { color: cssVar.colorTextSecondary, flex: 'none' },
  value: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
});

const ChangeRow = ({ change }: { change: SlideChange }) => {
  const { t } = useTranslation('plugin');

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
      <span {...stylex.props(styles.slide)}>
        {change.slide === null
          ? t(`builtins.${SlidesIdentifier}.render.newSlide`)
          : t(`builtins.${SlidesIdentifier}.render.slide`, { number: change.slide })}
      </span>
      {change.target && <span {...stylex.props(styles.value)}>{change.target}</span>}
      {change.before && <span {...stylex.props(styles.value, styles.before)}>{change.before}</span>}
      {(change.target || change.before) && change.after && <Icon icon={ArrowRightIcon} />}
      {change.after && <span {...stylex.props(styles.value)}>{change.after}</span>}
    </Flexbox>
  );
};

const EditSlides = ({
  pluginState: state,
}: BuiltinRenderProps<EditSlidesParams, SlidesWriteState>) => {
  const { t } = useTranslation('plugin');
  const openFilePreview = useChatStore((s) => s.openFilePreview);
  if (!state?.fileId) return null;

  // Changes without text, such as a move, are told by the summary in the title.
  const changes = (state.changes ?? []).filter(
    ({ after, before, target }) => after || before || target,
  );
  const more = changes.length - VISIBLE_CHANGES;

  return (
    <Block gap={12} padding={12} variant={'outlined'}>
      {changes.length > 0 && (
        <Flexbox gap={6}>
          {changes.slice(0, VISIBLE_CHANGES).map((change, index) => (
            <ChangeRow change={change} key={index} />
          ))}
          {more > 0 && (
            <Text fontSize={12} type={'secondary'}>
              {t(`builtins.${SlidesIdentifier}.render.more`, { count: more })}
            </Text>
          )}
        </Flexbox>
      )}
      <Flexbox horizontal align={'center'} gap={8}>
        <Button size={'small'} onClick={() => openFilePreview({ fileId: state.fileId })}>
          {t(`builtins.${SlidesIdentifier}.render.${state.applied ? 'open' : 'review'}`)}
        </Button>
        {state.applied && !!state.version && (
          <Text fontSize={12} type={'secondary'}>
            {t(`builtins.${SlidesIdentifier}.render.applied`, { version: state.version })}
          </Text>
        )}
      </Flexbox>
    </Block>
  );
};

export default EditSlides;
