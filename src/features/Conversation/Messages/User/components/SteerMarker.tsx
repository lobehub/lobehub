import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { CornerDownRight } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

/**
 * A steered instruction joined a run already in progress; the arrow marks it as
 * a follow-up to that run, the way a reply indents under its thread.
 */
const SteerMarker = memo(() => {
  const { t } = useTranslation('chat');

  return (
    <Tooltip title={t('steer.tag')}>
      <Icon
        aria-label={t('steer.tag')}
        color={cssVar.colorTextTertiary}
        icon={CornerDownRight}
        role={'img'}
        size={ICON_SIZE.md}
      />
    </Tooltip>
  );
});

SteerMarker.displayName = 'SteerMarker';

export default SteerMarker;
