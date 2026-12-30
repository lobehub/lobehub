import type { BinaryStatus, HeterogeneousCliAgentType } from '@lobechat/electron-client-ipc';
import type { SidebarAgentItem } from '@lobechat/types';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';

import type { HeterogeneousAgentClientConfig } from '@/features/HeterogeneousAgent/clientConfig';
import type { CreateHeteroAgentOptions } from '@/hooks/useCreateHeteroAgent';

export type HeteroDetectionMap = Partial<Record<HeterogeneousCliAgentType, BinaryStatus>>;

export interface ActionContext {
  agents: SidebarAgentItem[];
  createHeteroAgent: (
    definition: HeterogeneousAgentClientConfig,
    options?: CreateHeteroAgentOptions,
  ) => Promise<void>;
  /** Pre-fetched detection results for all hetero CLI types. Empty on web. */
  heteroDetections: HeteroDetectionMap;
  isDesktop: boolean;
  t: TFunction<'home'>;
}

export interface RecommendedAction {
  ctaKey: string;
  descriptionKey: string;
  execute: (ctx: ActionContext) => Promise<void>;
  /** i18n interpolation values for title/description/cta */
  i18nValues?: Record<string, string>;
  id: string;
  isEligible: (ctx: ActionContext) => boolean;
  /** Higher = shown earlier. Defaults to 0. */
  priority?: number;
  renderIcon: (size: number) => ReactNode;
  tagKey?: string;

  titleKey: string;
}
