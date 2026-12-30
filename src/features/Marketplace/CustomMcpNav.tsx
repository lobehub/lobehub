'use client';

import { Avatar, Flexbox } from '@lobehub/ui';
import { McpIcon } from '@lobehub/ui/icons';
import isEqual from 'fast-deep-equal';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useFetchInstalledPlugins } from '@/hooks/useFetchInstalledPlugins';
import { useToolStore } from '@/store/tool';

import { getCustomMcpItems, isCustomMcpNavActive } from './customMcpItems';

interface CustomMcpNavProps {
  search: string;
  subPath?: string;
}

export const CustomMcpNav = ({ search, subPath }: CustomMcpNavProps) => {
  const { t } = useTranslation('discover');
  const sectionTriggerStyle = useSectionTriggerStyle();
  useFetchInstalledPlugins();
  const items = useToolStore(getCustomMcpItems, isEqual);

  if (items.length === 0) return null;

  return (
    <Flexbox gap={2}>
      <div style={sectionTriggerStyle}>
        <SectionTitle>{t('apps.customMcp')}</SectionTitle>
      </div>
      {items.map((item) => {
        const customAvatar = item.avatar && item.avatar !== 'MCP_AVATAR' ? item.avatar : undefined;
        return (
          <WorkspaceLink key={item.key} to={item.path}>
            <NavItem
              active={isCustomMcpNavActive(item, subPath, search)}
              title={item.title}
              icon={
                customAvatar
                  ? ({ size }: { size: number }) => (
                      <Avatar alt={item.title} avatar={customAvatar} shape={'square'} size={size} />
                    )
                  : McpIcon
              }
            />
          </WorkspaceLink>
        );
      })}
    </Flexbox>
  );
};
