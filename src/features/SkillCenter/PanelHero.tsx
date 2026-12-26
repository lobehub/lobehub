import { Flexbox, Text } from '@lobehub/ui';
import type { ReactNode } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import SkillIcon from '@/features/Marketplace/Skills/SkillIcon';

import SkillName from './SkillName';

interface PanelHeroProps {
  /** Market category; it picks the icon. */
  category?: string | null;
  children?: ReactNode;
  description?: string | null;
  name: string;
  title: string;
}

/** What a skill is, at the top of its panel. */
const PanelHero = ({ category, children, description, name, title }: PanelHeroProps) => (
  <Flexbox gap={12}>
    <Flexbox horizontal align={'center'} gap={12}>
      <SkillIcon category={category} size={ICON_DISPLAY_SIZE.lg} />
      <SkillName name={name} size={'large'} title={title} />
    </Flexbox>
    {description && (
      <Text ellipsis={{ rows: 6, tooltip: description }} style={{ overflowWrap: 'anywhere' }}>
        {description}
      </Text>
    )}
    {children}
  </Flexbox>
);

PanelHero.displayName = 'SkillPanelHero';

export default PanelHero;
