import { Avatar, cssVar, Icon } from '@lobehub/ui';
import { type LucideIcon } from 'lucide-react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

interface ServerIconProps {
  icon: string | LucideIcon;
  label: string;
}

const ServerIcon = memo<ServerIconProps>(({ icon, label }) => {
  if (typeof icon === 'string') {
    return <Avatar alt={label} avatar={icon} shape={'square'} size={24} style={{ flex: 'none' }} />;
  }

  return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.xxl} />;
});

ServerIcon.displayName = 'ServerIcon';

export default ServerIcon;
