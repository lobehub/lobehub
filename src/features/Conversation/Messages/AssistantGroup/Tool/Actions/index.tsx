import { ActionIcon } from '@lobehub/ui';
import { LayoutPanelTop, LogsIcon, LucideBug, LucideBugOff } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensity } from '@/styles/density';

import { STEP_ACTION_ICON_SIZE } from '../../../../components/stepTriggerStyles';

interface ActionsProps {
  canToggleCustomToolRender?: boolean;
  setShowCustomToolRender?: (show: boolean) => void;
  setShowDebug?: (show: boolean) => void;
  showCustomToolRender?: boolean;
  showDebug?: boolean;
}

const Actions = memo<ActionsProps>(
  ({
    canToggleCustomToolRender,
    setShowCustomToolRender,
    setShowDebug,
    showCustomToolRender,
    showDebug,
  }) => {
    const { t } = useTranslation('plugin');
    const { density } = useDensity();
    const iconSize = STEP_ACTION_ICON_SIZE[density];

    return (
      <>
        {canToggleCustomToolRender && (
          <ActionIcon
            icon={showCustomToolRender ? LogsIcon : LayoutPanelTop}
            size={iconSize}
            title={showCustomToolRender ? t('inspector.args') : t('inspector.pluginRender')}
            onClick={() => {
              setShowCustomToolRender?.(!showCustomToolRender);
            }}
          />
        )}
        <ActionIcon
          active={showDebug}
          icon={showDebug ? LucideBugOff : LucideBug}
          size={iconSize}
          title={t(showDebug ? 'debug.off' : 'debug.on')}
          onClick={() => setShowDebug?.(!showDebug)}
        />
      </>
    );
  },
);

Actions.displayName = 'ToolActions';

export default Actions;
