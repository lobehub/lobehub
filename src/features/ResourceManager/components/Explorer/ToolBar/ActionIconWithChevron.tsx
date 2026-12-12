import { Button, cssVar, Flexbox, Icon } from '@lobehub/ui';
import { type LucideIcon } from 'lucide-react';
import { ChevronDownIcon } from 'lucide-react';
import { type ComponentProps } from 'react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

interface ActionIconWithChevronProps extends ComponentProps<typeof Button> {
  icon: LucideIcon;
}

const ActionIconWithChevron = memo<ActionIconWithChevronProps>(
  ({ icon, title, style, disabled, className, ...rest }) => {
    return (
      <Button
        {...rest}
        className={className}
        disabled={disabled}
        style={{ paddingInline: 4, ...style }}
        title={title}
        variant={'ghost'}
      >
        <Flexbox horizontal align={'center'} gap={4}>
          <Icon color={cssVar.colorIcon} icon={icon} size={ICON_SIZE.lg} />
          <Icon color={cssVar.colorIcon} icon={ChevronDownIcon} size={ICON_SIZE.sm} />
        </Flexbox>
      </Button>
    );
  },
);

ActionIconWithChevron.displayName = 'ActionIconWithChevron';

export default ActionIconWithChevron;
