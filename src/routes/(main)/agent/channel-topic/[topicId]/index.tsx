'use client';

import { Navigate, useLocation, useParams } from 'react-router';

/**
 * Links from before Channel runs opened at the Agent's topic URL: forward them there, keeping
 * the workspace prefix and any query.
 */
const LegacyChannelRunTopicRedirect = () => {
  const { topicId } = useParams<{ topicId: string }>();
  const { hash, search } = useLocation();

  return <Navigate replace to={`../${topicId}${search}${hash}`} />;
};

export default LegacyChannelRunTopicRedirect;
