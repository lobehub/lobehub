import { Icon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight } from 'lucide-react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

const styles = stylex.create({
  root: { display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 },
});

const SubmenuChevron = memo(() => (
  <Icon
    className={`lobe-submenu-chevron ${stylex.props(styles.root).className}`}
    icon={ChevronRight}
    size={ICON_SIZE.sm}
  />
));

SubmenuChevron.displayName = 'SubmenuChevron';

export default SubmenuChevron;
