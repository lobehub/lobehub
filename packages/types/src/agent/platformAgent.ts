/**
 * Platform agents are agents a deployment publishes for every user, defined
 * outside the app (the open-source build has none). A user adds one as an
 * ordinary agent row whose `slug` is {@link PLATFORM_AGENT_SLUG_PREFIX}`<id>`;
 * the row holds only what the user may override (model, provider, chat
 * config) and every read overlays the current {@link PlatformAgentDefinition}.
 */
export const PLATFORM_AGENT_SLUG_PREFIX = 'platform:';

export const toPlatformAgentSlug = (id: string): string => `${PLATFORM_AGENT_SLUG_PREFIX}${id}`;

/** The platform agent id a row's slug points at, or `undefined` for any other agent. */
export const parsePlatformAgentSlug = (slug?: string | null): string | undefined => {
  if (!slug?.startsWith(PLATFORM_AGENT_SLUG_PREFIX)) return undefined;
  const id = slug.slice(PLATFORM_AGENT_SLUG_PREFIX.length);
  return id || undefined;
};

export const isPlatformAgentSlug = (slug?: string | null): boolean =>
  parsePlatformAgentSlug(slug) !== undefined;

/** The card a platform agent shows before a user adds it. */
export interface PlatformAgentSummary {
  /** Emoji or image URL. */
  avatar: string;
  backgroundColor?: string;
  description: string;
  id: string;
  tags?: string[];
  title: string;
}

/** Everything a platform agent defines; overlaid on the user's row at read time. */
export interface PlatformAgentDefinition {
  /** Emoji or image URL. */
  avatar: string;
  backgroundColor?: string;
  description: string;
  /** Default model; used only when the user's row has none. */
  model?: string;
  openingMessage?: string;
  openingQuestions?: string[];
  /** Builtin tool identifiers the agent runs with. */
  plugins?: string[];
  /** Default provider; used only when the user's row has none. */
  provider?: string;
  /** Platform skill ids and/or builtin skill ids the agent runs with. */
  skills?: string[];
  systemRole: string;
  tags?: string[];
  title: string;
}
