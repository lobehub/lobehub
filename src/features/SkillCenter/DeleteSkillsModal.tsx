'use client';

import {
  Button,
  Checkbox,
  createModal,
  Flexbox,
  type ModalInstance,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { t } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useSkillSyncActions } from '../SkillSync/useSkillSync';
import { deleteParams, type DeletePlace } from './deletePlaces';

interface DeleteSkillsProps {
  onDeleted: () => void;
  places: DeletePlace[];
}

const DeleteSkillsContent = ({ onDeleted, places }: DeleteSkillsProps) => {
  const { t: translate } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();
  const { remove } = useSkillSyncActions();
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const chosen = places.filter(({ key }) => !kept.has(key));

  const confirm = async () => {
    setDeleting(true);
    const deleted = await remove(deleteParams(chosen));
    // Also when a part failed, which a toast says: the places listed here are outdated by then.
    close();
    if (deleted) onDeleted();
  };

  const nameOf = (place: DeletePlace) => {
    const name =
      place.key === 'library'
        ? translate('skillCenter.nav.library')
        : 'folder' in place && place.folder
          ? translate('skillCenter.delete.folder', { folder: place.folder })
          : translate('skillCenter.delete.computer');
    return place.count > 1 ? `${name} ${place.count}` : name;
  };
  const outcomeOf = (place: DeletePlace) => {
    if (place.key === 'library') return translate('skillCenter.delete.libraryDesc');
    return 'keptAt' in place && place.keptAt
      ? translate('skillCenter.delete.linkDesc', { path: place.keptAt })
      : translate('skillCenter.delete.computerDesc');
  };

  // Said once when it is the same everywhere.
  const shared = places.length > 1 && new Set(places.map(outcomeOf)).size === 1;

  return (
    <Flexbox gap={20}>
      <Flexbox gap={14}>
        {shared && <Text type={'secondary'}>{outcomeOf(places[0])}</Text>}
        {places.map((place) => {
          const outcome = !shared && (
            <Text fontSize={12} style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
              {outcomeOf(place)}
            </Text>
          );
          // With one place there is nothing to pick.
          if (places.length === 1)
            return (
              <Flexbox gap={2} key={place.key}>
                <Text>{nameOf(place)}</Text>
                {outcome}
              </Flexbox>
            );
          return (
            <Checkbox
              checked={!kept.has(place.key)}
              disabled={deleting}
              key={place.key}
              onChange={(checked) =>
                setKept((current) => {
                  const next = new Set(current);
                  if (checked) next.delete(place.key);
                  else next.add(place.key);
                  return next;
                })
              }
            >
              <Flexbox gap={2}>
                <span>{nameOf(place)}</span>
                {outcome}
              </Flexbox>
            </Checkbox>
          );
        })}
      </Flexbox>
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button disabled={deleting} onClick={close}>
          {translate('common:cancel')}
        </Button>
        <Button
          disabled={chosen.length === 0}
          loading={deleting}
          variant={'destructive'}
          onClick={() => void confirm()}
        >
          {translate('common:delete')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

DeleteSkillsContent.displayName = 'DeleteSkillsContent';

/** Asks where to delete skills from, with everything ticked, and does it. */
export const openDeleteSkillsModal = ({
  titles,
  ...props
}: DeleteSkillsProps & { titles: string[] }): ModalInstance =>
  createModal({
    content: <DeleteSkillsContent {...props} />,
    footer: null,
    maskClosable: true,
    title:
      titles.length === 1
        ? t('skillCenter.delete.title', { name: titles[0], ns: 'setting' })
        : t('skillCenter.delete.titleMany', { count: titles.length, ns: 'setting' }),
    width: 'min(90vw, 440px)',
  });
