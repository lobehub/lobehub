import { Flexbox, Text } from '@lobehub/ui';
import type { ReactNode } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import SkillIcon from '@/features/Marketplace/Skills/SkillIcon';
import PortalMoreMenu from '@/features/Portal/components/PortalMoreMenu';
import type { PortalMoreMenuConfig } from '@/features/Portal/components/PortalMoreMenu/types';

import SkillName from './SkillName';

interface PanelHeroProps {
  /** Market category; it picks the icon. */
  category?: string | null;
  children?: ReactNode;
  description?: string | null;
  /** What else can be done with the skill, behind the `…` at the end of its name. */
  menu?: PortalMoreMenuConfig;
  name: string;
  title: string;
}

/** What a skill is, at the top of its panel. */
const PanelHero = ({ category, children, description, menu, name, title }: PanelHeroProps) => (
  <Flexbox gap={12}>
    <Flexbox horizontal align={'center'} gap={12}>
      <SkillIcon category={category} size={ICON_DISPLAY_SIZE.lg} />
      <SkillName name={name} size={'large'} title={title} />
      <PortalMoreMenu config={menu} />
    </Flexbox>
    {description && (
      <Text ellipsis={{ rows: 3, tooltip: description }} style={{ overflowWrap: 'anywhere' }}>
        {description}
      </Text>
    )}
    {children}
  </Flexbox>
);

PanelHero.displayName = 'SkillPanelHero';

export default PanelHero;
