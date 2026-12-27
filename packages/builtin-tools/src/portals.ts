import type { BuiltinLiveViewResolver, BuiltinPortal, BuiltinPortalTitle } from '@lobechat/types';

const builtinToolsPortals: Record<string, BuiltinPortal> = {};

/** Optional custom header content per tool, rendered in the portal title slot. */
const builtinToolsPortalTitles: Record<string, BuiltinPortalTitle> = {};

/** Optional header right-actions per tool, rendered next to the portal close. */
const builtinToolsPortalActions: Record<string, BuiltinPortalTitle> = {};

/** Tools whose calls can be watched beside the conversation while they run. */
const builtinToolsLiveViews: Record<string, BuiltinLiveViewResolver> = {};

interface BuiltinPortalRegistration {
  actions?: Record<string, BuiltinPortalTitle>;
  liveViews?: Record<string, BuiltinLiveViewResolver>;
  portals?: Record<string, BuiltinPortal>;
  titles?: Record<string, BuiltinPortalTitle>;
}

export const registerBuiltinPortals = ({
  actions,
  liveViews,
  portals,
  titles,
}: BuiltinPortalRegistration): void => {
  if (portals) Object.assign(builtinToolsPortals, portals);
  if (titles) Object.assign(builtinToolsPortalTitles, titles);
  if (actions) Object.assign(builtinToolsPortalActions, actions);
  if (liveViews) Object.assign(builtinToolsLiveViews, liveViews);
};

export const getBuiltinPortal = (identifier?: string): BuiltinPortal | undefined => {
  if (!identifier) return undefined;
  return builtinToolsPortals[identifier];
};

export const getBuiltinPortalTitle = (identifier?: string): BuiltinPortalTitle | undefined => {
  if (!identifier) return undefined;
  return builtinToolsPortalTitles[identifier];
};

export const getBuiltinPortalAction = (identifier?: string): BuiltinPortalTitle | undefined => {
  if (!identifier) return undefined;
  return builtinToolsPortalActions[identifier];
};

export const getBuiltinLiveView = (identifier?: string): BuiltinLiveViewResolver | undefined => {
  if (!identifier) return undefined;
  return builtinToolsLiveViews[identifier];
};
