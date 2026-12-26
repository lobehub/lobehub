'use client';

import { Button } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { useSkillSyncRun } from '../SkillSync/useSkillSync';
import type { SkillCardData } from './skillCards';

/** The one step a skill is waiting for; a decision is made in its panel, while reading. */
const CardAction = ({ card, onOpen }: { card: SkillCardData; onOpen: () => void }) => {
  const { t } = useTranslation('setting');
  const run = useSkillSyncRun();
  const { entry, item, status, view } = card;

  if (view.warning)
    return (
      <Button size={'small'} variant={'secondary'} onClick={onOpen}>
        {t('skillSync.action.decide')}
      </Button>
    );
  if (status === 'cloudChanges' && entry?.id)
    return (
      <Button
        loading={run.running}
        size={'small'}
        variant={'secondary'}
        onClick={() => run.download({ ids: [entry.id!] })}
      >
        {t('skillCenter.action.update')}
      </Button>
    );
  if (view.action === 'upload' && entry?.dir)
    return (
      <Button
        loading={run.running}
        size={'small'}
        variant={'secondary'}
        onClick={() => run.upload({ dirs: [entry.dir!] })}
      >
        {t(item ? 'skillCenter.action.uploadChanges' : 'skillCenter.action.upload')}
      </Button>
    );
  return null;
};

CardAction.displayName = 'SkillCardAction';

export default CardAction;
