import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Query parameter that asks the MCP detail page to install the server and open
 * a chat with it, e.g. `/marketplace/mcp/<identifier>?install=1`. The website's
 * "Use in LobeHub" button links here, so a visitor does not have to find and
 * press Install and then "Use in chat" themselves.
 */
export const MCP_INSTALL_QUERY = 'install';

const TRUTHY_VALUES = new Set(['1', 'true']);

/** Whether the URL asks for the install-and-chat flow. Any other value is ignored. */
export const isMcpInstallRequested = (searchParams: URLSearchParams) => {
  const value = searchParams.get(MCP_INSTALL_QUERY);
  return value !== null && TRUTHY_VALUES.has(value.trim().toLowerCase());
};

export interface McpAutoInstallState {
  /** The viewer may install and edit plugins. */
  allowed: boolean;
  installed: boolean;
  /**
   * Everything the decision reads has loaded: the installed-plugin list, the
   * Market sign-in status and the inbox agent the chat opens on.
   */
  ready: boolean;
}

/**
 * What an `?install=1` visit does once the page can tell:
 * - `wait`: keep the parameter until the state loads.
 * - `skip`: drop it without acting (the viewer may not install).
 * - `chat`: already installed, so go straight to the chat; never reinstall.
 * - `install`: install, then open the chat once it is installed.
 */
export const resolveMcpAutoInstallAction = ({
  allowed,
  installed,
  ready,
}: McpAutoInstallState): 'chat' | 'install' | 'skip' | 'wait' => {
  if (!ready) return 'wait';
  if (!allowed) return 'skip';
  return installed ? 'chat' : 'install';
};

/**
 * Read the one-shot `?install=` request. `consume` drops the parameter from the
 * URL (history replace) so a reload or back navigation does not run it again.
 */
export const useMcpInstallDeepLink = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = isMcpInstallRequested(searchParams);

  const consume = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(MCP_INSTALL_QUERY);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  return { consume, requested };
};
