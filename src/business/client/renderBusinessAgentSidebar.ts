import type { ReactNode } from 'react';

/**
 * Business slot: the sidebar of an agent page a deployment adds, shown in place of the agent's
 * topic list. `undefined` keeps the built-in sidebar; the open-source build adds no such page.
 */
export const renderBusinessAgentSidebar = (_pathname: string): ReactNode => undefined;
