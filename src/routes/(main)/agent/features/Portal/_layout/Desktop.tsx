import { useTopicDrawerPortalHostViewType } from '@/features/AgentTasks/hooks/useTopicDrawerArtifactPortal';
import { PortalContent } from '@/features/Portal/router';
import { PortalViewType } from '@/store/chat/slices/portal/initialState';

import Body from '../features/Body';

const Layout = () => {
  const viewType = useTopicDrawerPortalHostViewType();

  return (
    <PortalContent
      renderBody={(body) => <Body isArtifact={viewType === PortalViewType.Artifact}>{body}</Body>}
      viewType={viewType}
    />
  );
};

export default Layout;
