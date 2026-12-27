export const OVERVIEW_PANEL_WIDTH = 340;
export const MIN_PANEL_WIDTH = 300;
export const MAX_PANEL_WIDTH = 1200;
// A canvas is a laid-out page; narrower than this it reflows into its mobile layout.
export const CANVAS_MIN_WIDTH = 560;
// Skills, documents and web clips list long names with a version and actions on
// each row; narrower than this the names truncate to a few characters.
export const RESOURCE_MIN_WIDTH = 420;
const RESOURCE_TABS = new Set(['documents', 'skills', 'web']);

export const isResourceTab = (tab: string) => RESOURCE_TABS.has(tab);

interface WorkingPanelPreference {
  showRightPanel?: boolean;
  showWorkingOverview: boolean;
  workingSidebarWidth: number;
}

export interface WorkingPanelPlaceholder {
  overview: boolean;
  rightPanelWidth?: number;
}

// Mirrors the sidebar's first paint, where the row is not measured yet and
// every width fits, so a skeleton can hold the same space before it mounts.
export const resolveWorkingPanelPlaceholder = ({
  showRightPanel,
  showWorkingOverview,
  workingSidebarWidth,
}: WorkingPanelPreference): WorkingPanelPlaceholder => ({
  overview: showWorkingOverview,
  rightPanelWidth: showRightPanel
    ? Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, workingSidebarWidth))
    : undefined,
});
