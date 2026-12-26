'use client';

import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import { Button, Icon } from '@lobehub/ui';
import { ArrowUpRightIcon, LayoutDashboardIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { getDashboardPath } from '@/features/Dashboard/utils/path';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useServerConfigStore } from '@/store/serverConfig';

import type { AddWidgetToDashboardState } from '../../types';

/** Where the widget landed, one click from the board itself. */
const AddedToDashboard = memo<AddWidgetToDashboardState>(
  ({ dashboardId, dashboardTitle, projectId }) => {
    const { t } = useTranslation('dashboard');
    const navigate = useWorkspaceAwareNavigate();
    // Dashboard routes exist only in the desktop shell — on mobile the Open
    // action would navigate nowhere, so the card just states the placement.
    const isMobile = useServerConfigStore((s) => s.isMobile);

    return (
      <ToolResult>
        <ToolResultList>
          <ToolResultRow
            icon={<Icon icon={LayoutDashboardIcon} />}
            title={dashboardTitle}
            actions={
              !isMobile && (
                <Button
                  data-open-dashboard={dashboardId}
                  icon={ArrowUpRightIcon}
                  size={'small'}
                  onClick={() => navigate(getDashboardPath({ id: dashboardId, projectId }))}
                >
                  {t('chat.openDashboard')}
                </Button>
              )
            }
          />
        </ToolResultList>
      </ToolResult>
    );
  },
);

AddedToDashboard.displayName = 'DashboardAddedToDashboard';

export default AddedToDashboard;
