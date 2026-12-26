import { isDesktop } from '@lobechat/const';
import { type PartialDeep } from 'type-fest';

import { BusinessGlobalService } from '@/business/client/services/BusinessGlobalService';
import { takeSpaBootstrap } from '@/libs/spaBootstrap';
import { lambdaClient } from '@/libs/trpc/client';
import { type VersionResponseData } from '@/server/routeHandlers/api/version/route';
import { getElectronStoreState } from '@/store/electron';
import { electronSyncSelectors } from '@/store/electron/selectors';
import { type LobeAgentConfig } from '@/types/agent';
import { type GlobalRuntimeConfig } from '@/types/serverConfig';

// The app is no longer published to npm (`@lobehub/chat` stopped at 1.x), so the
// latest stable GitHub release is the source of truth. `releases/latest` skips
// prereleases (canary / nightly builds).
const VERSION_URL = 'https://api.github.com/repos/lobehub/lobehub/releases/latest';
const SERVER_VERSION_URL = '/api/version';

class GlobalService extends BusinessGlobalService {
  /**
   * get latest stable version from GitHub releases
   * @throws Error when the request fails (e.g. rate limited) or the response has no tag,
   * so the UI can offer a retry instead of reading as "up to date"
   */
  getLatestVersion = async (): Promise<string> => {
    const res = await fetch(VERSION_URL);
    if (!res.ok) throw new Error(`Failed to fetch latest version: ${res.status}`);

    const data = await res.json();
    const tag: unknown = data?.['tag_name'];
    if (typeof tag !== 'string') throw new Error('Latest release has no tag name');

    return tag.replace(/^v/, '');
  };

  /**
   * get server version from /api/version
   * @returns version string if available, null only if server returns 404 (API doesn't exist on old server)
   * @throws Error for other failures (network errors, 500s, etc.) to allow SWR retry
   */
  getServerVersion = async (): Promise<string | null> => {
    const origin = (() => {
      if (isDesktop) {
        const remoteServerUrl = electronSyncSelectors.remoteServerUrl(getElectronStoreState());
        if (!remoteServerUrl) return undefined;

        try {
          return new URL(remoteServerUrl).origin;
        } catch {
          // fallback: use as-is; URL construction below will throw if invalid
          return remoteServerUrl;
        }
      }

      return undefined;
    })();

    if (!origin) return null;

    const url = new URL(SERVER_VERSION_URL, origin).toString();
    const res = await fetch(url);

    // Only treat 404 as "server doesn't support version API"
    // Other errors (500, network issues) should throw to allow retry
    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch server version: ${res.status}`);
    }

    const data: VersionResponseData = await res.json();

    return data.version;
  };

  /** The first call of the page answers from the server-rendered bootstrap when there is one. */
  getGlobalConfig = async (): Promise<GlobalRuntimeConfig> => {
    return takeSpaBootstrap('globalConfig') ?? lambdaClient.config.getGlobalConfig.query();
  };

  getDefaultAgentConfig = async (): Promise<PartialDeep<LobeAgentConfig>> => {
    return lambdaClient.config.getDefaultAgentConfig.query();
  };
}

export const globalService = new GlobalService();
