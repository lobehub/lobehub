import { useServerConfigStore } from '@/store/serverConfig';

/**
 * @deprecated Channels no longer depend on the `channel` flag; this only waits for the server
 * config to load. Kept so existing callers keep compiling. For the sidebar entry use
 * `useChannelSidebarEnabled`.
 */
export const useChannelsEnabled = () => useServerConfigStore((s) => s.serverConfigInit);
