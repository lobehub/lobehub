import type { IconProps } from '@lobehub/ui';
import type { ReactNode } from 'react';

export interface BusinessWorkingSidebarTab {
  /** Shown among the tabs from the start, without opening it from the menu first. */
  defaultOpen?: boolean;
  icon?: IconProps['icon'];
  key: string;
  label: ReactNode;
  pane: ReactNode;
}

export interface BusinessWorkingSidebarTabsContext {
  activeAgentId?: string;
  topicId?: string;
}

export function useBusinessWorkingSidebarTabs(
  _context: BusinessWorkingSidebarTabsContext,
): BusinessWorkingSidebarTab[] {
  return [];
}
