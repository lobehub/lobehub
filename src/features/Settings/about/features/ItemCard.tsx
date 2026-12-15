import { Block, cssVar, Icon } from '@lobehub/ui';
import { type LucideIcon } from 'lucide-react';
import { memo } from 'react';

import { useDensity } from '@/styles/density';

export interface ItemCardProps {
  href: string;
  icon?: LucideIcon;
  label: string;
  value: string;
}

const ItemCard = memo<ItemCardProps>(({ label, icon, href }) => {
  const { compact, tokens } = useDensity();

  return (
    <a href={href} rel="noreferrer" style={{ color: 'inherit' }} target="_blank">
      <Block
        clickable
        horizontal
        gap={tokens.contentGap}
        paddingBlock={tokens.spaceBase}
        paddingInline={compact ? 12 : 18}
      >
        {icon && <Icon fill={cssVar.colorText} icon={icon} size={tokens.iconSize} />}
        {label}
      </Block>
    </a>
  );
});

export default ItemCard;
