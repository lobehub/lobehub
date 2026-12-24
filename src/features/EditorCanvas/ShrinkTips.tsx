'use client';

import { Button, Flexbox, Popover, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  content: { maxWidth: 320, paddingBlock: 4, paddingInline: 4 },
  list: {
    color: cssVar.colorTextSecondary,
    lineHeight: 1.8,
    marginBlock: 0,
    paddingInlineStart: 20,
  },
});

const TIP_KEYS = [
  'pageEditor.sizeLimit.shrink.splitPages',
  'pageEditor.sizeLimit.shrink.attachLarge',
  'pageEditor.sizeLimit.shrink.removeOld',
] as const;

/** "How to reduce": concrete ways to bring a page back under its size limit. */
const ShrinkTips = () => {
  const { t } = useTranslation('file');

  return (
    <Popover
      placement={'bottomRight'}
      trigger={'click'}
      content={
        <Flexbox gap={8} {...stylex.props(styles.content)}>
          <Text weight={500}>{t('pageEditor.sizeLimit.shrink.title')}</Text>
          <ul {...stylex.props(styles.list)}>
            {TIP_KEYS.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </Flexbox>
      }
    >
      <Button size={'small'}>{t('pageEditor.sizeLimit.shrink.action')}</Button>
    </Popover>
  );
};

export default ShrinkTips;
