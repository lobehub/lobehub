'use client';

import { Button, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { CircleSlashIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useSwitchTopicEngine } from '@/features/TopicEngine/useSwitchTopicEngine';

import BaseErrorForm from './BaseErrorForm';

interface EngineRefusedCardProps {
  onRetry: () => void;
  topicId: string;
}

/**
 * A turn the new engine could not start, in a topic that stays on it. A topic never leaves an
 * engine by itself, so the card offers it.
 */
const EngineRefusedCard = memo<EngineRefusedCardProps>(({ onRetry, topicId }) => {
  const { t } = useTranslation(['chat', 'common']);
  const switchEngine = useSwitchTopicEngine();

  return (
    <BaseErrorForm
      avatar={<Icon color={cssVar.colorWarning} icon={CircleSlashIcon} size={ICON_SIZE.xxl} />}
      desc={t('engineRefused.desc')}
      title={t('engineRefused.title')}
      action={
        <Flexbox horizontal gap={8} justify={'flex-end'} style={{ flexShrink: 0 }} wrap={'wrap'}>
          <Button onClick={onRetry}>{t('retry', { ns: 'common' })}</Button>
          <Button variant={'primary'} onClick={() => void switchEngine(topicId, 'legacy', onRetry)}>
            {t('input.switchEngine.action')}
          </Button>
        </Flexbox>
      }
    />
  );
});

EngineRefusedCard.displayName = 'EngineRefusedCard';

export default EngineRefusedCard;
