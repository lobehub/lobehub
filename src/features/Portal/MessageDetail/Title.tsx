import { Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { oneLineEllipsis } from '@/styles';

const Title = () => {
  const { t } = useTranslation('portal');

  return (
    <Flexbox horizontal align={'center'} gap={4}>
      <Text
        className={stylex.props(oneLineEllipsis).className}
        style={{ fontSize: 16 }}
        type={'secondary'}
      >
        {t('messageDetail')}
      </Text>
    </Flexbox>
  );
};

export default Title;
