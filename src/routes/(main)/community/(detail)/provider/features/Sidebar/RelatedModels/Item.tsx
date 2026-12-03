import { Block, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { densityTokens } from '@/styles/density.stylex';
import { type DiscoverProviderDetailModelItem } from '@/types/discover';

const styles = stylex.create({
  desc: {
    flex: '1',
    margin: '0',
    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorTextSecondary,
  },
  title: {
    margin: '0',
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    color: { 'default': null, ':hover': cssVar.colorLink },
  },
});

const RelatedItem = memo<DiscoverProviderDetailModelItem>(({ description, id, displayName }) => {
  const { t } = useTranslation('models');
  return (
    <Block horizontal gap={12} key={id} padding={12} variant={'outlined'}>
      <ModelIcon model={id} size={ICON_DISPLAY_SIZE.md} style={{ flex: 'none' }} type={'avatar'} />
      <Flexbox
        flex={1}
        gap={6}
        style={{
          overflow: 'hidden',
        }}
      >
        <Text ellipsis as={'h2'} className={stylex.props(styles.title).className}>
          {displayName || id}
        </Text>
        <Text
          as={'p'}
          className={stylex.props(styles.desc).className}
          ellipsis={{
            rows: 2,
          }}
        >
          {description && t(`${id}.description`, { defaultValue: description })}
        </Text>
      </Flexbox>
    </Block>
  );
});

export default RelatedItem;
