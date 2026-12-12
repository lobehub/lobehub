import { type DropdownMenuPlacement } from '@lobehub/ui';
import { type AiModelForSelect } from 'model-bank';
import { type ComponentType } from 'react';

import { type EnabledProviderWithModels } from '@/types/aiProvider';

export type PricingMode = 'image' | 'video';

/**
 * A model listed in its own section above the provider list. Declared here rather than imported
 * from the business guard, because a host overriding that module may not export the type.
 */
export interface FeaturedModel {
  /** Short tag after the model name saying what sets it apart, e.g. `Free`. */
  badge?: string;
  /**
   * @deprecated The panel ignores this; the row's hover detail panel describes the model. Kept so
   * hosts that still pass it type-check; remove once none do.
   */
  description?: string;
  modelId: string;
  providerId: string;
}

/** What the panel shows of a provider: its rail entry and the provider choices of a row. */
export interface ProviderSummary {
  id: string;
  logo?: string;
  name: string;
  source?: EnabledProviderWithModels['source'];
}

export interface ModelWithProviders {
  displayName: string;
  model: AiModelForSelect;
  providers: ProviderSummary[];
}

export type ListItem =
  | {
      data: ModelWithProviders;
      type: 'model-item-single';
    }
  | {
      data: ModelWithProviders;
      type: 'model-item-multiple';
    }
  | {
      badge?: string;
      model: AiModelForSelect;
      provider: EnabledProviderWithModels;
      type: 'featured-model-item';
    }
  | {
      type: 'no-provider';
    };

export type DropdownPlacement = DropdownMenuPlacement;

export interface ModelSwitchPanelProps {
  /** Muted text shown after the active model's name, e.g. its reasoning effort */
  activeSecondaryText?: string;
  children?: React.ReactNode;
  /**
   * When set (e.g. image/video generation), uses this list instead of enabled chat models.
   */
  enabledList?: EnabledProviderWithModels[];
  /**
   * Pinned below the list across the full panel width, e.g. the selected model's reasoning
   * effort. The panel stays generic: the host owns what the footer controls.
   */
  footer?: React.ReactNode;
  /**
   * Current model ID. If not provided, uses currentAgentModel from store.
   */
  model?: string;
  /**
   * Optional row component for generation UIs (e.g. ImageModelItem). Requires `enabledList` + `pricingMode`.
   */
  ModelItemComponent?: ComponentType<any>;
  /** Explanation of any restrictions applied by the host. */
  notice?: React.ReactNode;
  /**
   * Callback when model changes. If not provided, uses updateAgentConfig from store.
   */
  onModelChange?: (params: { model: string; provider: string }) => Promise<void>;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
  /**
   * Whether to open the panel on hover. Defaults to true.
   */
  openOnHover?: boolean;
  /**
   * Dropdown placement. Defaults to 'topLeft'.
   */
  placement?: DropdownPlacement;
  /**
   * Pass-through to ModelDetailPanel for image/video approximate pricing.
   */
  pricingMode?: PricingMode;
  /**
   * Current provider ID. If not provided, uses currentAgentModelProvider from store.
   */
  provider?: string;
}
