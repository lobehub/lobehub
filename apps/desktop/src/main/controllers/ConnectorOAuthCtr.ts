import path from 'node:path';

import { OFFICIAL_CLOUD_URL, OFFICIAL_URL } from '@lobechat/const/url';
import type {
  ConnectorOAuthIpc,
  ConnectorOAuthRequest,
  ConnectorOAuthResult,
} from '@lobechat/electron-client-ipc/types';
import { BrowserWindow, session } from 'electron';

import { preloadDir } from '@/const/dir';
import { createLogger } from '@/utils/logger';
import { CONNECTOR_OAUTH_RESULT_CHANNEL } from '~common/connectorOAuth';

import { ControllerModule, IpcMethod } from './index';
import RemoteServerConfigCtr from './RemoteServerConfigCtr';

const logger = createLogger('controllers:ConnectorOAuthCtr');

/** Origins a server's connector callback may use: official API and app origins differ. */
const callbackOriginsOf = (remoteOrigin: string) =>
  [OFFICIAL_CLOUD_URL, OFFICIAL_URL].includes(remoteOrigin)
    ? [OFFICIAL_CLOUD_URL, OFFICIAL_URL]
    : [remoteOrigin];

/** `origin + pathname` of a URL, or `undefined` when it does not parse. */
const callbackKey = (value: string) => {
  try {
    const url = new URL(value);
    return url.origin + url.pathname;
  } catch {
    return undefined;
  }
};

interface PendingAuthorization {
  cancel: () => void;
  canceled: boolean;
}

export default class ConnectorOAuthCtr extends ControllerModule implements ConnectorOAuthIpc {
  static override readonly groupName = 'connectorOAuth';

  #pendingAuthorizations = new Map<string, PendingAuthorization>();
  /**
   * Callback URLs (`origin + pathname`) of the windows open now, with how many
   * use each. One listener on the shared partition serves them all: a listener
   * per window would replace the one an earlier, still-open window relies on.
   */
  #activeCallbacks = new Map<string, number>();

  @IpcMethod()
  async acceptsCallbackUrl(): Promise<boolean> {
    return true;
  }

  @IpcMethod()
  async authorize(params: ConnectorOAuthRequest): Promise<ConnectorOAuthResult> {
    const pending: PendingAuthorization = {
      cancel: () => {
        pending.canceled = true;
      },
      canceled: false,
    };
    if (params.requestId) this.#pendingAuthorizations.set(params.requestId, pending);
    try {
      return await this.#authorizeWindow(params, pending);
    } finally {
      if (params.requestId) this.#pendingAuthorizations.delete(params.requestId);
    }
  }

  @IpcMethod()
  async cancel({ requestId }: { requestId: string }): Promise<void> {
    this.#pendingAuthorizations.get(requestId)?.cancel();
  }

  /**
   * The window has none of the app's cookies, so the server only knows who is
   * finishing the authorization from the app's access token: send it to the
   * callback of an open window, and to nothing else. Returns the release for
   * when the window is done.
   */
  #sendAccessTokenTo(session: Electron.Session, callbackUrl: URL): () => void {
    const key = callbackUrl.origin + callbackUrl.pathname;
    this.#activeCallbacks.set(key, (this.#activeCallbacks.get(key) ?? 0) + 1);
    const remoteServerConfig = this.app.getController(RemoteServerConfigCtr);
    session.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestKey = callbackKey(details.url);
      if (!requestKey || !this.#activeCallbacks.has(requestKey)) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      // The token belongs to the server the app uses now. If the user switched
      // servers while the window was open, it is not the callback's to receive.
      void Promise.all([
        remoteServerConfig.getRemoteServerUrl(),
        remoteServerConfig.getAccessToken(),
      ])
        .then(([remoteUrl, token]) =>
          token &&
          remoteUrl &&
          callbackOriginsOf(new URL(remoteUrl).origin).includes(new URL(details.url).origin)
            ? token
            : null,
        )
        .catch(() => null)
        .then((token) => {
          const requestHeaders = { ...details.requestHeaders };
          if (token) requestHeaders['Oidc-Auth'] = token;
          callback({ requestHeaders });
        });
    });

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.#activeCallbacks.get(key) ?? 1) - 1;
      if (count > 0) this.#activeCallbacks.set(key, count);
      else this.#activeCallbacks.delete(key);
    };
  }

  async #authorizeWindow(
    params: ConnectorOAuthRequest,
    pending: PendingAuthorization,
  ): Promise<ConnectorOAuthResult> {
    const authorizationUrl = new URL(params.authorizationUrl);
    const remoteUrl = await this.app.getController(RemoteServerConfigCtr).getRemoteServerUrl();
    if (pending.canceled) return 'dismissed';
    // The registered redirect URI may be another address that passes the browser on, so the
    // server names the page it ends at. Only the server's own callback gets the access token
    // and reports the result; self-hosted servers trust only their own origin.
    const expectedCallback =
      params.callbackUrl ?? authorizationUrl.searchParams.get('redirect_uri');
    const callbackUrl = remoteUrl
      ? callbackOriginsOf(new URL(remoteUrl).origin)
          .map((origin) => new URL('/oauth/connector/callback', origin))
          .find((url) => url.href === expectedCallback)
      : undefined;
    const state = authorizationUrl.searchParams.get('state');
    if (!['https:', 'http:'].includes(authorizationUrl.protocol) || !callbackUrl || !state) {
      return 'failed';
    }

    if (params.freshSession) await session.fromPartition('connector-oauth').clearStorageData();
    if (pending.canceled) return 'dismissed';
    const parent = this.app.browserManager.getMainWindow().browserWindow;
    const popup = new BrowserWindow({
      autoHideMenuBar: true,
      height: 720,
      parent,
      title: 'Connector authorization',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        partition: 'connector-oauth',
        preload: path.join(preloadDir, 'connectorOAuth.js'),
        sandbox: true,
        webviewTag: false,
      },
      width: 600,
    });

    // Keep third-party content out of the desktop's authenticated session and
    // deny local navigation, nested windows, and device permission requests.
    popup.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    popup.webContents.session.setPermissionCheckHandler(() => false);
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const releaseCallback = this.#sendAccessTokenTo(popup.webContents.session, callbackUrl);
    const guardNavigation = (event: Electron.Event, url: string) => {
      if (!['https:', 'http:'].includes(new URL(url).protocol)) event.preventDefault();
    };
    popup.webContents.on('will-navigate', guardNavigation);
    popup.webContents.on('will-redirect', guardNavigation);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: ConnectorOAuthResult) => {
        if (settled) return;
        settled = true;
        releaseCallback();
        clearTimeout(timer);
        parent.removeListener('closed', onParentClosed);
        if (!popup.isDestroyed()) popup.destroy();
        resolve(result);
      };
      pending.cancel = () => {
        pending.canceled = true;
        finish('dismissed');
      };
      const onParentClosed = () => finish('dismissed');
      const timer = setTimeout(() => finish('timeout'), 5 * 60_000);
      parent.once('closed', onParentClosed);
      popup.once('closed', () => finish('dismissed'));
      popup.webContents.on('render-process-gone', () => finish('failed'));
      popup.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
        if (isMainFrame && code !== -3) finish('failed'); // ERR_ABORTED is normal on redirects.
      });
      popup.webContents.ipc.on(CONNECTOR_OAUTH_RESULT_CHANNEL, (event, data) => {
        if (event.senderFrame !== popup.webContents.mainFrame) return;
        const url = new URL(event.senderFrame.url);
        if (
          url.origin !== callbackUrl.origin ||
          url.pathname !== callbackUrl.pathname ||
          url.searchParams.get('state') !== state ||
          data?.type !== 'lobe-connector-oauth' ||
          (data.connectorId && data.connectorId !== params.connectorId)
        )
          return;

        if (data.success === true && data.connectorId === params.connectorId) finish('success');
        else if (data.success === false) finish('failed');
      });
      // Never log this URL: it contains the user's OAuth state and PKCE challenge.
      popup.loadURL(authorizationUrl.href).catch((error: { code?: string }) => {
        if (error.code === 'ERR_ABORTED') return; // The provider navigated before loading finished.
        logger.error('Failed to load connector authorization page');
        finish('failed');
      });
    });
  }
}
