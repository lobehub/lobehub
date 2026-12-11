import type { MotionValue } from 'motion/react';
import type { ComponentType } from 'react';

import type { UserStore } from '@/store/user';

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

export type WhatsNewMotionComponent = ComponentType<{ progress: MotionValue<number> }>;

export interface WhatsNewItem<Slug extends string = string> {
  /** Optional interactive action row rendered under the copy, separated by a divider. */
  Action?: ComponentType;
  /** Optional hero component rendered in the top 200px band without the spring loop. */
  Hero?: ComponentType;
  /** When true, newcomers without conversation history are also eligible to see this item. */
  includeNewUsers?: boolean;
  isRelevant: (state: UserStore) => boolean;
  Motion?: WhatsNewMotionComponent;
  /**
   * Only accounts created before this time (ms) see the item; later accounts acknowledge it
   * silently, since they never knew the behavior it announces.
   */
  registeredBefore?: number;
  slug: Slug;
  useCopy: () => WhatsNewCopy;
  useToggle?: () => WhatsNewToggle;
}

export interface WhatsNewItemsResult {
  items: WhatsNewItem[];
  ready: boolean;
}
