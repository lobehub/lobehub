import type { MotionValue } from 'motion/react';
import type { ComponentType } from 'react';

import type { UserStore } from '@/store/user';

import type { WhatsNewSlug } from './slugs';

export interface WhatsNewCopy {
  description: string;
  settingHint?: string;
  settingLabel?: string;
  title: string;
}

export interface WhatsNewToggle {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export interface WhatsNewItem {
  isRelevant: (state: UserStore) => boolean;
  Motion: ComponentType<{ progress: MotionValue<number> }>;
  slug: WhatsNewSlug;
  useCopy: () => WhatsNewCopy;
  useToggle?: () => WhatsNewToggle;
}
