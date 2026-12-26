import type { LucideIcon } from 'lucide-react';

import type { BuiltinAgentProfileTab } from '@/features/AgentProfileTabs/tabOptions';

import type { BusinessAgentProfileTab } from '../agentProfileTabs';

export interface BusinessAgentProfileTabItem {
  /** The built-in page it is listed after, in the same sidebar section. */
  after: BuiltinAgentProfileTab;
  icon: LucideIcon;
  label: string;
  value: BusinessAgentProfileTab;
}

export interface BusinessAgentProfileTabsContext {
  agentId: string;
  /** The member may open the pages that edit this agent's configuration. */
  canConfigure: boolean;
  /** The agent runs on an external engine that brings its own tools. */
  heterogeneous: boolean;
}

const NO_TABS: BusinessAgentProfileTabItem[] = [];

/** Business slot: the added profile pages this member sees. Keep the result referentially stable. */
export const useBusinessAgentProfileTabs = (
  _context: BusinessAgentProfileTabsContext,
): BusinessAgentProfileTabItem[] => NO_TABS;
