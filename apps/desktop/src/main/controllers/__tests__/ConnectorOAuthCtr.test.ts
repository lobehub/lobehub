import { EventEmitter } from 'node:events';

import { BrowserWindow, session } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';
import { CONNECTOR_OAUTH_RESULT_CHANNEL } from '~common/connectorOAuth';

import ConnectorOAuthCtr from '../ConnectorOAuthCtr';

const clearStorageData = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  ipcMain: { handle: vi.fn() },
  session: { fromPartition: vi.fn(() => ({ clearStorageData })) },
}));
vi.mock('@/const/dir', () => ({ preloadDir: '/preload' }));
vi.mock('../RemoteServerConfigCtr', () => ({ default: class {} }));

const callback = 'https://server.example/oauth/connector/callback';
const authorizationUrl = `https://provider.example/authorize?state=expected-state&redirect_uri=${encodeURIComponent(callback)}`;
const params = { authorizationUrl, connectorId: 'connector-1', requestId: 'attempt-1' };

const makePopup = () => {
  const popup = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    isDestroyed: vi.fn(() => false),
    loadURL: vi.fn().mockResolvedValue(undefined),
    webContents: Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(),
      mainFrame: { url: `${callback}?state=expected-state&code=code` },
      session: {
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        webRequest: { onBeforeSendHeaders: vi.fn() },
      },
      setWindowOpenHandler: vi.fn(),
    }),
  });
  popup.destroy.mockImplementation(() => {
    popup.isDestroyed.mockReturnValue(true);
    popup.emit('closed');
  });
  return popup;
};

describe('ConnectorOAuthCtr', () => {
  let popup: ReturnType<typeof makePopup>;
  let parent: EventEmitter;
  let controller: ConnectorOAuthCtr;
  let remoteUrl: string;
  let remoteLookup: Promise<string> | undefined;
  let accessToken: string | null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    popup = makePopup();
    parent = new EventEmitter();
    remoteUrl = 'https://server.example';
    remoteLookup = undefined;
    accessToken = 'desktop-token';
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return popup as unknown as BrowserWindow;
    });
    controller = new ConnectorOAuthCtr({
      browserManager: { getMainWindow: () => ({ browserWindow: parent }) },
      getController: () => ({
        getAccessToken: async () => accessToken,
        getRemoteServerUrl: async () => remoteLookup ?? remoteUrl,
      }),
    } as unknown as App);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const success = { connectorId: 'connector-1', success: true, type: 'lobe-connector-oauth' };
  const send = (data = success, senderFrame = popup.webContents.mainFrame) =>
    popup.webContents.ipc.emit(CONNECTOR_OAUTH_RESULT_CHANNEL, { senderFrame }, data);

  it('cancels only the matching authorization and cleans up the native window', async () => {
    const result = controller.authorize(params);
    await Promise.resolve();
    controller.cancel({ requestId: 'other-attempt' });
    expect(popup.destroy).not.toHaveBeenCalled();
    controller.cancel({ requestId: params.requestId });
    await expect(result).resolves.toBe('dismissed');
    expect(popup.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(parent.listenerCount('closed')).toBe(0);
    // A stale callback or repeated cancellation cannot complete the request again.
    send();
    controller.cancel({ requestId: params.requestId });
    expect(popup.destroy).toHaveBeenCalledOnce();
  });

  it('does not open a native window if canceled while resolving the server URL', async () => {
    let resolveRemote!: (url: string) => void;
    remoteLookup = new Promise((resolve) => {
      resolveRemote = resolve;
    });
    const result = controller.authorize(params);
    controller.cancel({ requestId: params.requestId });
    resolveRemote(remoteUrl);
    await expect(result).resolves.toBe('dismissed');
    expect(BrowserWindow).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens an isolated native window and completes without window.opener', async () => {
    const result = controller.authorize(params);
    await Promise.resolve();
    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'connector-oauth',
          preload: '/preload/connectorOAuth.js',
          sandbox: true,
          webviewTag: false,
        },
      }),
    );
    expect(popup.loadURL).toHaveBeenCalledWith(authorizationUrl);
    send();
    await expect(result).resolves.toBe('success');
    expect(popup.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(parent.listenerCount('closed')).toBe(0);
  });

  type HeadersListener = (
    details: { requestHeaders: Record<string, string>; url: string },
    callback: (response: { requestHeaders: Record<string, string> }) => void,
  ) => void;
  const lastHeadersListener = (window: ReturnType<typeof makePopup>) =>
    vi
      .mocked(window.webContents.session.webRequest.onBeforeSendHeaders)
      .mock.calls.at(-1)![0] as unknown as HeadersListener;
  const headersFor = (listener: HeadersListener, url: string) =>
    new Promise<Record<string, string>>((resolve) => {
      listener({ requestHeaders: { Accept: 'text/html' }, url }, ({ requestHeaders }) =>
        resolve(requestHeaders),
      );
    });
  const withToken = { 'Accept': 'text/html', 'Oidc-Auth': 'desktop-token' };
  const withoutToken = { Accept: 'text/html' };

  it('sends the access token to the callback only, so the server knows who finishes it', async () => {
    const result = controller.authorize(params);
    await Promise.resolve();
    const listener = lastHeadersListener(popup);

    await expect(
      headersFor(listener, `${callback}?code=code&state=expected-state`),
    ).resolves.toEqual(withToken);
    for (const url of [
      authorizationUrl,
      'https://server.example/oauth/connector/other',
      'https://evil.example/oauth/connector/callback?state=expected-state',
      'not a url',
    ]) {
      await expect(headersFor(listener, url)).resolves.toEqual(withoutToken);
    }
    accessToken = null;
    await expect(headersFor(listener, callback)).resolves.toEqual(withoutToken);

    accessToken = 'desktop-token';
    send();
    await expect(result).resolves.toBe('success');
    await expect(headersFor(listener, callback)).resolves.toEqual(withoutToken);
  });

  it('stops sending the token once the app has switched to another server', async () => {
    void controller.authorize(params);
    await Promise.resolve();
    const listener = lastHeadersListener(popup);
    await expect(headersFor(listener, callback)).resolves.toEqual(withToken);

    // The token now belongs to the other server.
    remoteUrl = 'https://other.example';
    await expect(headersFor(listener, callback)).resolves.toEqual(withoutToken);
  });

  it('keeps sending the token to an earlier window while a later one is open', async () => {
    // The official server has two callback origins, so two windows can wait on different ones.
    remoteUrl = 'https://lobehub.com';
    const appCallback = 'https://app.lobehub.com/oauth/connector/callback';
    const siteCallback = 'https://lobehub.com/oauth/connector/callback';
    const authorizeVia = (redirectUri: string, requestId: string) => {
      const url = new URL(authorizationUrl);
      url.searchParams.set('redirect_uri', redirectUri);
      return controller.authorize({ ...params, authorizationUrl: url.href, requestId });
    };

    const first = authorizeVia(appCallback, 'attempt-1');
    await Promise.resolve();
    const second = makePopup();
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return second as unknown as BrowserWindow;
    });
    const later = authorizeVia(siteCallback, 'attempt-2');
    await Promise.resolve();
    // Both windows share one partition, so the listener registered last serves both.
    const listener = lastHeadersListener(second);

    await expect(headersFor(listener, appCallback)).resolves.toEqual(withToken);
    await expect(headersFor(listener, siteCallback)).resolves.toEqual(withToken);

    controller.cancel({ requestId: 'attempt-1' });
    await expect(first).resolves.toBe('dismissed');
    await expect(headersFor(listener, appCallback)).resolves.toEqual(withoutToken);
    await expect(headersFor(listener, siteCallback)).resolves.toEqual(withToken);

    controller.cancel({ requestId: 'attempt-2' });
    await expect(later).resolves.toBe('dismissed');
    await expect(headersFor(listener, siteCallback)).resolves.toEqual(withoutToken);
  });

  it.each([
    ['https://lobehub.com', 'https://app.lobehub.com/oauth/connector/callback'],
    ['https://app.lobehub.com/', 'https://lobehub.com/oauth/connector/callback'],
  ])(
    'accepts the official callback alias for %s and binds completion to it',
    async (server, redirectUri) => {
      remoteUrl = server;
      const url = new URL(authorizationUrl);
      url.searchParams.set('redirect_uri', redirectUri);
      const result = controller.authorize({ ...params, authorizationUrl: url.href });
      await Promise.resolve();
      expect(popup.loadURL).toHaveBeenCalledWith(url.href);

      // Even the other trusted official origin cannot complete this attempt.
      popup.webContents.mainFrame.url = new URL(
        '/oauth/connector/callback?state=expected-state',
        server,
      ).href;
      send();
      expect(popup.destroy).not.toHaveBeenCalled();
      popup.webContents.mainFrame.url = `${redirectUri}?state=expected-state`;
      send();
      await expect(result).resolves.toBe('success');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    ['https://lobehub.com', 'https://other.lobehub.com/oauth/connector/callback'],
    ['https://lobehub.com', 'https://app.lobehub.com.evil.example/oauth/connector/callback'],
    ['https://lobehub.com', 'http://app.lobehub.com/oauth/connector/callback'],
    ['https://lobehub.com', 'https://app.lobehub.com:8443/oauth/connector/callback'],
    ['https://lobehub.com', 'https://app.lobehub.com/other'],
    ['https://server.example', 'https://app.lobehub.com/oauth/connector/callback'],
  ])('rejects an untrusted redirect from %s to %s', async (server, redirectUri) => {
    remoteUrl = server;
    const url = new URL(authorizationUrl);
    url.searchParams.set('redirect_uri', redirectUri);
    await expect(controller.authorize({ ...params, authorizationUrl: url.href })).resolves.toBe(
      'failed',
    );
    expect(BrowserWindow).not.toHaveBeenCalled();
  });

  it('follows the callback the server names when the redirect URI is another address', async () => {
    remoteUrl = 'https://app.lobehub.com';
    const redirectUri = 'https://oidc.lobehub.com/connector/callback';
    const callbackUrl = 'https://lobehub.com/oauth/connector/callback';
    const url = new URL(authorizationUrl);
    url.searchParams.set('redirect_uri', redirectUri);
    const result = controller.authorize({ ...params, authorizationUrl: url.href, callbackUrl });
    await Promise.resolve();

    // Only the page of the server gets the token, not the address that passes the browser on.
    const listener = lastHeadersListener(popup);
    await expect(headersFor(listener, redirectUri)).resolves.toEqual(withoutToken);
    await expect(headersFor(listener, callbackUrl)).resolves.toEqual(withToken);

    popup.webContents.mainFrame.url = `${redirectUri}?state=expected-state`;
    send();
    expect(popup.destroy).not.toHaveBeenCalled();
    popup.webContents.mainFrame.url = `${callbackUrl}?state=expected-state`;
    send();
    await expect(result).resolves.toBe('success');
  });

  it.each([
    'https://evil.example/oauth/connector/callback',
    'https://server.example/other',
    'http://server.example/oauth/connector/callback',
  ])('rejects %s as the callback, whatever the redirect URI is', async (callbackUrl) => {
    await expect(controller.authorize({ ...params, callbackUrl })).resolves.toBe('failed');
    expect(BrowserWindow).not.toHaveBeenCalled();
  });

  it('tells the page that it follows the callback', async () => {
    await expect(controller.acceptsCallbackUrl()).resolves.toBe(true);
  });

  it('keeps waiting after an aborted load caused by navigation', async () => {
    popup.loadURL.mockRejectedValue(Object.assign(new Error('aborted'), { code: 'ERR_ABORTED' }));
    const result = controller.authorize(params);
    await Promise.resolve();
    await Promise.resolve();
    popup.webContents.emit('did-fail-load', {}, -3, '', '', true);
    expect(popup.destroy).not.toHaveBeenCalled();
    send();
    await expect(result).resolves.toBe('success');
  });

  it('rejects a different callback origin, path, state, connector or subframe', async () => {
    const result = controller.authorize(params);
    await Promise.resolve();
    for (const url of [
      'https://evil.example/oauth/connector/callback?state=expected-state',
      'https://server.example/other?state=expected-state',
      `${callback}?state=wrong-state`,
    ]) {
      popup.webContents.mainFrame.url = url;
      send();
    }
    popup.webContents.mainFrame.url = `${callback}?state=expected-state`;
    send({ ...success, connectorId: 'other' });
    send(success, { url: popup.webContents.mainFrame.url });
    expect(popup.destroy).not.toHaveBeenCalled();
    send();
    await expect(result).resolves.toBe('success');
  });

  it.each([
    'file:///etc/passwd',
    'https://evil.example/authorize?state=x&redirect_uri=https://evil.example/callback',
  ])('rejects unsafe input %s', async (url) => {
    await expect(controller.authorize({ ...params, authorizationUrl: url })).resolves.toBe(
      'failed',
    );
    expect(BrowserWindow).not.toHaveBeenCalled();
  });

  it.each(['closed', 'denied', 'timeout', 'load-failure', 'parent-closed'])(
    'settles %s and cleans up',
    async (scenario) => {
      const result = controller.authorize(params);
      await Promise.resolve();
      if (scenario === 'closed') popup.emit('closed');
      if (scenario === 'parent-closed') parent.emit('closed');
      if (scenario === 'denied') send({ ...success, success: false });
      if (scenario === 'timeout') vi.advanceTimersByTime(5 * 60_000);
      if (scenario === 'load-failure')
        popup.webContents.emit('did-fail-load', {}, -105, '', '', true);
      await expect(result).resolves.toBe(
        scenario === 'closed' || scenario === 'parent-closed'
          ? 'dismissed'
          : scenario === 'timeout'
            ? 'timeout'
            : 'failed',
      );
      expect(vi.getTimerCount()).toBe(0);
      expect(parent.listenerCount('closed')).toBe(0);
    },
  );

  it('blocks nested windows and local navigation but permits provider redirects', async () => {
    const result = controller.authorize(params);
    await Promise.resolve();
    expect(popup.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    const appNavigation = { preventDefault: vi.fn() };
    const fileRedirect = { preventDefault: vi.fn() };
    const providerRedirect = { preventDefault: vi.fn() };
    popup.webContents.emit('will-navigate', appNavigation, 'app://renderer');
    popup.webContents.emit('will-redirect', fileRedirect, 'file:///etc/passwd');
    popup.webContents.emit('will-redirect', providerRedirect, 'https://login.example/authorize');
    expect(appNavigation.preventDefault).toHaveBeenCalledOnce();
    expect(fileRedirect.preventDefault).toHaveBeenCalledOnce();
    expect(providerRedirect.preventDefault).not.toHaveBeenCalled();
    expect(popup.destroy).not.toHaveBeenCalled();
    popup.emit('closed');
    await expect(result).resolves.toBe('dismissed');
    expect(vi.getTimerCount()).toBe(0);
    expect(parent.listenerCount('closed')).toBe(0);
  });
  it('clears only the OAuth partition before opening an additional-account window', async () => {
    const pending = controller.authorize({ ...params, freshSession: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(session.fromPartition).toHaveBeenCalledWith('connector-oauth');
    expect(clearStorageData).toHaveBeenCalledOnce();
    expect(clearStorageData.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(BrowserWindow).mock.invocationCallOrder[0],
    );
    send();
    expect(await pending).toBe('success');
  });
});
