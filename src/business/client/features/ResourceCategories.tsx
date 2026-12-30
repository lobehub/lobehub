import type { LucideIcon } from 'lucide-react';

export interface BusinessResourceCategory {
  icon: LucideIcon;
  key: string;
  /** A section of its own in the library sidebar instead of a type of Works. */
  section?: boolean;
  titleKey: string;
  url: string;
}

export function useBusinessResourceCategories(): BusinessResourceCategory[] {
  return [];
}
