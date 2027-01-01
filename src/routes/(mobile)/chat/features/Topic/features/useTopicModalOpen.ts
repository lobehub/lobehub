import { useEffect } from 'react';

import { useWorkspaceModal } from '@/hooks/useWorkspaceModal';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

/**
 * Open state of the mobile chat topic modal. Closed when the chat page
 * unmounts, so leaving the chat with the modal open does not carry it to the
 * next chat page.
 */
export const useTopicModalOpen = () => {
  const [showTopic, toggleMobileTopic] = useGlobalStore((s) => [
    systemStatusSelectors.mobileShowTopic(s),
    s.toggleMobileTopic,
  ]);

  useEffect(() => () => toggleMobileTopic(false), [toggleMobileTopic]);

  return useWorkspaceModal(showTopic, toggleMobileTopic);
};
