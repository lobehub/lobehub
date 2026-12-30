// Fixture: a card with one primary action and a fill secondary — taste, not this rule.
import { Button, Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

interface ConnectCardProps {
  name: string;
  onConnect: () => void;
  onLearnMore: () => void;
}

const ConnectCard = memo<ConnectCardProps>(({ name, onConnect, onLearnMore }) => {
  const { t } = useTranslation('setting');

  return (
    <Flexbox gap={12}>
      <Text>{name}</Text>
      <Flexbox horizontal gap={8}>
        <Button variant={'secondary'} onClick={onLearnMore}>
          {t('integration.learnMore')}
        </Button>
        <Button variant={'primary'} onClick={onConnect}>
          {t('integration.connect')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

export default ConnectCard;
