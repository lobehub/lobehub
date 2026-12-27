import { memo } from 'react';

import { useRegisterFilesHotkeys, useSaveDocumentHotkey } from '@/hooks/useHotkeys';

import { useProfileStore } from './store';
import { useRefreshConfigOnOpen } from './useRefreshConfigOnOpen';

const ProfileHydration = memo(() => {
  const flushSave = useProfileStore((s) => s.flushSave);
  useRegisterFilesHotkeys();
  useSaveDocumentHotkey(flushSave);
  useRefreshConfigOnOpen();

  return null;
});

export default ProfileHydration;
