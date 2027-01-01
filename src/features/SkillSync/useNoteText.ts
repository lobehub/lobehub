import { useTranslation } from 'react-i18next';

import { useElectronStore } from '@/store/electron';
import { desktopStateSelectors } from '@/store/electron/selectors';

import type { SkillSyncNote } from './skillSyncView';

/** What a note says, with the paths in it as short as the person knows them. */
export const useNoteText = (note: SkillSyncNote | undefined): string | undefined => {
  const { t } = useTranslation('setting');
  const path = useElectronStore(
    desktopStateSelectors.displayRelativePath(note && 'path' in note ? note.path : ''),
  );
  return note && t(`skillSync.note.${note.key}`, { ...note, path });
};
