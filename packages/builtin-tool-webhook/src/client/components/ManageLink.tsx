'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

const styles = stylex.create({
  link: {
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
  },
});

/**
 * The agent's Webhook page, where webhooks are managed and keys issued. `WorkspaceLink` adds the
 * active workspace's prefix, so it opens in the scope the conversation lives in.
 */
const ManageLink = ({ agentId }: { agentId: string }) => {
  const { t } = useTranslation('plugin');

  return (
    <WorkspaceLink to={`/agent/${agentId}/webhook`} {...stylex.props(styles.link)}>
      {t('builtins.builtin-webhook.render.manage')}
    </WorkspaceLink>
  );
};

export default ManageLink;
