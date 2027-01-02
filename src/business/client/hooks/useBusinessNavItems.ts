import type { NavItem } from '@/hooks/useNavLayout';

export interface BusinessNavItem extends NavItem {
  /** Optional i18n key and namespace for the sidebar customizer; falls back to `title`. */
  labelKey?: string;
  labelNs?: string;
}

/**
 * Additional navigation entries contributed to the main sidebar.
 * Empty by default.
 */
export const useBusinessNavItems = (): BusinessNavItem[] => [];
