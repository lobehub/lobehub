/**
 * Business slot: profile pages a deployment adds beside the built-in ones.
 *
 * Each value is the page's path under `/agent/:aid`. It lists them so a URL is recognised as part
 * of the profile group; {@link useBusinessAgentProfileTabs} says which of them a member sees, and
 * {@link BusinessAgentPageRoutes} mounts them. The open-source build adds none.
 */
export type BusinessAgentProfileTab = never;

export const businessAgentProfileTabs: readonly BusinessAgentProfileTab[] = [];
