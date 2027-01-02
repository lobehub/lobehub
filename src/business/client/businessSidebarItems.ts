export interface BusinessSidebarItemPlacement {
  /**
   * Default position when absent from a saved layout:
   * - `'start'` leads the navigation links right below the header rows.
   * - `'end'` (default) sits just above the accordion sections.
   */
  defaultPlacement?: 'end' | 'start';
  /** Whether the item starts hidden in the "More" menu by default. */
  hiddenByDefault?: boolean;
  id: string;
}

/**
 * Additional sidebar navigation keys registered by a deployment.
 * Empty by default.
 */
export const BUSINESS_SIDEBAR_ITEMS: readonly BusinessSidebarItemPlacement[] = [];
