import { Button, Text } from '@lobehub/ui';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import type { DeckSaver } from './deckSaver';

const SaveStatus = ({ saver }: { saver: DeckSaver }) => {
  const { t } = useTranslation('slides');
  const status = useSyncExternalStore(saver.subscribe, saver.getStatus);

  if (status === 'error') {
    return (
      <Button danger size={'small'} type={'text'} onClick={() => void saver.flush()}>
        {t('save.error')} · {t('save.retry')}
      </Button>
    );
  }

  return (
    <Text
      aria-live={'polite'}
      fontSize={12}
      style={{ paddingInline: 4, whiteSpace: 'nowrap' }}
      type={status === 'conflict' ? 'danger' : 'secondary'}
    >
      {t(`save.${status}`)}
    </Text>
  );
};

export default SaveStatus;
