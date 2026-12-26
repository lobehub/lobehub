import { useGlobalStore } from '@/store/global';
import { mcpAppActions } from '@/store/mcpApp/action';
import { mcpAppSelectors, useMcpAppStore } from '@/store/mcpApp/store';

/**
 * Open a link in the connected app that declares it, in the app's side panel
 * tab. Returns `false` when no app of the open conversation takes the link.
 */
export const openAppLink = (url: string): boolean => {
  const state = useMcpAppStore.getState();
  const app = mcpAppSelectors.linkApp(url)(state);
  if (!app) return false;

  useGlobalStore.getState().openWorkingSidebar(app.tab);
  mcpAppActions.showLink(app.call.id, url);
  const running = mcpAppSelectors.entry(app.call.id)(state);
  if (!running || running.status === 'error')
    void import('./openEntrypoint').then(({ openMcpAppEntrypoint }) =>
      openMcpAppEntrypoint(app.call),
    );
  return true;
};
