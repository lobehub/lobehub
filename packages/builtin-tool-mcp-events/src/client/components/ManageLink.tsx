'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

const styles = stylex.create({
  link: {
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
  },
});

/**
 * Where subscriptions are managed. `WorkspaceLink` adds the active workspace's
 * prefix, so the link opens `/settings/automations` or
 * `/:slug/settings/automations` to match where the conversation lives (契约 3.7).
 */
const ManageLink = memo(() => {
  const { t } = useTranslation('plugin');

  return (
    <WorkspaceLink to={'/settings/automations'} {...stylex.props(styles.link)}>
      {t('builtins.builtin-mcp-events.render.manage')}
    </WorkspaceLink>
  );
});

ManageLink.displayName = 'McpEventsManageLink';

export default ManageLink;
