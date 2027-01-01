// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the glyph's svg sits inside ActionIcon's icon span; no slot reaches it
import { ActionIcon, createStaticStyles } from '@lobehub/ui';
import { PanelRightCloseIcon, PanelRightOpenIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

// The glyph's svg sits inside ActionIcon's icon span; no slot reaches it.
const fallback = createStaticStyles(({ css }) => ({
  root: css`
    &:dir(rtl) svg {
      transform: scaleX(-1);
    }
  `,
}));

interface RailToggleProps {
  onToggle: () => void;
  railVisible: boolean;
}

const RailToggle = memo<RailToggleProps>(({ onToggle, railVisible }) => {
  const { t } = useTranslation('home');
  const label = railVisible ? t('dashboard.rail.hide') : t('dashboard.rail.show');

  return (
    <ActionIcon
      aria-controls={'home-rail'}
      aria-expanded={railVisible}
      aria-label={label}
      className={fallback.root}
      data-testid={'home-rail-toggle'}
      icon={railVisible ? PanelRightCloseIcon : PanelRightOpenIcon}
      size={'small'}
      title={label}
      variant={'borderless'}
      onClick={onToggle}
    />
  );
});

RailToggle.displayName = 'RailToggle';

export default RailToggle;
