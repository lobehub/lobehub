/**
 * Curated categories sourced from the marketplace onboarding-full API.
 * Slugs match the top-level keys of the API response.
 */
export enum MarketplaceCategory {
  BusinessStrategy = 'business-strategy',
  ContentCreation = 'content-creation',
  CreatorEconomy = 'creator-economy',
  DesignCreative = 'design-creative',
  Engineering = 'engineering',
  FinanceLegal = 'finance-legal',
  LearningResearch = 'learning-research',
  Marketing = 'marketing',
  Operations = 'operations',
  PeopleHR = 'people-hr',
  PersonalLife = 'personal-life',
  ProductManagement = 'product-management',
  SalesCustomer = 'sales-customer',
}

export const MARKETPLACE_CATEGORY_VALUES = Object.values(MarketplaceCategory);

/**
 * A curated agent template offered by the marketplace.
 */
export interface AgentTemplate {
  /** Who published it in the marketplace (LobeHub for the curated set). */
  author?: string;
  /** Optional emoji or image URL — falls back to a category default in the UI. */
  avatar?: string;
  category: MarketplaceCategory;
  /** Optional one-line capability summary. Upstream marketplace API may omit this. */
  description?: string;
  /** Times it was added; orders the Marketplace's featured picks. */
  forkCount?: number;
  /** Marketplace identifier (e.g. 'agent-template-copywriter'). */
  id: string;
  /** Skills and tools it ships with. */
  pluginCount?: number;
  /** Human-readable title (English Title Case). */
  title: string;
}

/** One item of the onboarding-full API response, before normalization. */
export interface RawAgentTemplate {
  author?: { name?: string } | string;
  avatar?: string;
  description?: string;
  forkCount?: number;
  identifier?: string;
  name?: string;
  pluginCount?: number;
}
