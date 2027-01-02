import crypto from 'node:crypto';
import querystring from 'node:querystring';
import { URL } from 'node:url';

import type {
  AuthorizationProgress,
  DataSyncConfig,
  MarketAuthorizationParams,
} from '@lobechat/electron-client-ipc';
import { AUTHORIZATION_LOCAL_NETWORK_DENIED } from '@lobechat/electron-client-ipc';
import { BrowserWindow, shell } from 'electron';

import { isDev } from '@/const/env';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';
import { openAuthorizationUrl } from '@/utils/authorizationUrl';
import { isLanHost, isLocalNetworkDenial } from '@/utils/localNetworkDenial';
import { createLogger } from '@/utils/logger';
import { netFetch } from '@/utils/net-fetch';
import { getOidcBaseUrl } from '@/utils/oidcBaseUrl';
import { setDesktopUserAgentHeader } from '@/utils/user-agent';

import { ControllerModule, IpcMethod } from './index';
import RemoteServerConfigCtr from './RemoteServerConfigCtr';

const logger = createLogger('controllers:AuthCtr');

class LocalNetworkDeniedError extends Error {
  constructor() {
    super(AUTHORIZATION_LOCAL_NETWORK_DENIED);
  }
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const MAX_POLL_TIME = 2 * 60 * 1000; // 2 minutes (reduced from 5 minutes for better UX)
const POLL_INTERVAL = 3000; // 3 seconds

// Refresh the access token only once it is within this window of its expiry. Kept
// small (minutes) on purpose: a buffer that is large relative to the server's
// access-token lifetime makes the token look "expiring soon" right after login,
// refreshing on every launch/activation and churning refresh-token rotations.
const TOKEN_REFRESH_BUFFER = 10 * 60 * 1000; // 10 minutes

/**
 * Authentication Controller
 * Implements OAuth authorization flow using intermediate page + polling mechanism
 */
export default class AuthCtr extends ControllerModule {
  static override readonly groupName = 'auth';
  /**
   * Remote server configuration controller
   */
  private get remoteServerConfigCtr() {
    return this.app.getController(RemoteServerConfigCtr);
  }

  /**
   * Current PKCE parameters
   */
  private codeVerifier: string | null = null;
  private authRequestState: string | null = null;

  /**
   * Polling related parameters
   */

  private pollingInterval: NodeJS.Timeout | null = null;
  private cachedRemoteUrl: string | null = null;

  /** Where the current authorization began. Its code is exchanged there too. */
  private oidcBaseUrl: string | null = null;

  /**
   * Auto-refresh timer
   */

  private autoRefreshTimer: NodeJS.Timeout | null = null;

  /**
   * Construct redirect_uri, ensuring the same URI is used for authorization and token exchange
   * @param remoteUrl Remote server URL
   */
  private constructRedirectUri(remoteUrl: string): string {
    const callbackUrl = new URL('/oidc/callback/desktop', remoteUrl);

    return callbackUrl.toString();
  }

  /**
   * Request OAuth authorization
   */
  @IpcMethod()
  async requestAuthorization(config: DataSyncConfig) {
    // Clear any old authorization state
    this.clearAuthorizationState();

    const remoteUrl = await this.remoteServerConfigCtr.getRemoteServerUrl(config);

    // Cache remote server URL for subsequent polling
    this.cachedRemoteUrl = remoteUrl ?? null;

    logger.info(
      `Requesting OAuth authorization, storageMode:${config.storageMode} server URL: ${remoteUrl}`,
    );
    // Reaching a server on the LAN is what makes macOS ask for Local Network access, so ask it
    // here, while LobeHub is in front, rather than from the poll once the browser has taken over.
    // An answer already given as "Don't Allow" fails at once, and a browser sign-in would then
    // end in a poll that can never reach the server.
    if (!remoteUrl) {
      this.clearAuthorizationState();
      return { error: 'Remote server URL is not configured', success: false };
    }
    if (await this.isBlockedFromServer(remoteUrl)) {
      this.clearAuthorizationState();
      this.broadcastAuthorizationFailed(AUTHORIZATION_LOCAL_NETWORK_DENIED);
      return { error: AUTHORIZATION_LOCAL_NETWORK_DENIED, success: false };
    }

    try {
      // Generate PKCE parameters
      logger.debug('Generating PKCE parameters');
      const codeVerifier = this.generateCodeVerifier();
      const codeChallenge = await this.generateCodeChallenge(codeVerifier);
      this.codeVerifier = codeVerifier;

      // Generate state parameter to prevent CSRF attacks
      this.authRequestState = crypto.randomBytes(16).toString('hex');
      logger.debug(`Generated state parameter: ${this.authRequestState}`);

      // Construct authorization URL with new redirect_uri
      this.oidcBaseUrl = await getOidcBaseUrl(remoteUrl);
      const authUrl = new URL(`${this.oidcBaseUrl}/auth`);
      const redirectUri = this.constructRedirectUri(remoteUrl);

      logger.info('redirectUri', redirectUri);

      // Add query parameters
      authUrl.search = querystring.stringify({
        client_id: 'lobehub-desktop',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'consent',
        redirect_uri: redirectUri,
        // https://github.com/lobehub/lobe-chat/pull/8450
        resource: 'urn:lobehub:chat',
        response_type: 'code',
        scope: 'profile email offline_access',
        state: this.authRequestState,
      });

      logger.info(`Constructed authorization URL: ${authUrl.toString()}`);

      // Open the authorization URL in the default browser, or hand it to a dev launcher
      const destination = await openAuthorizationUrl(authUrl.toString(), {
        isDev,
        openExternal: (url) => shell.openExternal(url),
      });
      logger.debug(`Authorization URL sent to the ${destination}`);

      this.broadcastAuthorizationProgress({
        elapsed: 0,
        maxPollTime: MAX_POLL_TIME,
        phase: 'browser_opened',
      });

      // Start polling for credentials
      this.startPolling();

      return { success: true };
    } catch (error) {
      logger.error('Authorization request failed:', error);
      return { error: (error as Error).message, success: false };
    }
  }

  /** Whether macOS Local Network privacy refuses a request to this LAN server. */
  private async isBlockedFromServer(remoteUrl: string) {
    if (process.platform !== 'darwin' || !isLanHost(new URL(remoteUrl).hostname)) return false;
    try {
      await netFetch(remoteUrl, { method: 'HEAD' });
      return false;
    } catch (error) {
      const blocked = isLocalNetworkDenial(errorMessage(error), remoteUrl);
      if (blocked) logger.warn(`macOS Local Network privacy blocks ${remoteUrl}`);
      return blocked;
    }
  }

  /**
   * Cancel current authorization process
   */
  @IpcMethod()
  async cancelAuthorization() {
    if (this.authRequestState) {
      logger.info('User cancelled authorization');
      this.clearAuthorizationState();
      this.broadcastAuthorizationProgress({
        elapsed: 0,
        maxPollTime: MAX_POLL_TIME,
        phase: 'cancelled',
      });
      return { success: true };
    }
    return { error: 'No active authorization', success: false };
  }

  /**
   * Request Market OAuth authorization (desktop)
   */
  @IpcMethod()
  async requestMarketAuthorization(params: MarketAuthorizationParams) {
    const { authUrl } = params;

    if (!authUrl) {
      const errorMessage = 'Market authorization URL is required';
      logger.error(errorMessage);
      return { error: errorMessage, success: false };
    }

    logger.info(`Requesting market authorization via: ${authUrl}`);
    try {
      await shell.openExternal(authUrl);
      logger.debug('Opening market authorization URL in default browser');
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Market authorization request failed:', error);
      return { error: message, success: false };
    }
  }

  /**
   * Start polling mechanism to get credentials
   */
  private startPolling() {
    if (!this.authRequestState) {
      logger.error('No handoff ID available for polling');
      return;
    }

    logger.info('Starting credential polling');

    const startTime = Date.now();

    // Broadcast initial state
    this.broadcastAuthorizationProgress({
      elapsed: 0,
      maxPollTime: MAX_POLL_TIME,
      phase: 'waiting_for_auth',
    });

    this.pollingInterval = setInterval(async () => {
      const elapsed = Date.now() - startTime;

      // Broadcast progress on every tick
      this.broadcastAuthorizationProgress({
        elapsed,
        maxPollTime: MAX_POLL_TIME,
        phase: 'waiting_for_auth',
      });

      try {
        // Check if polling has timed out
        if (elapsed > MAX_POLL_TIME) {
          logger.warn('Credential polling timed out');
          this.clearAuthorizationState();
          this.broadcastAuthorizationFailed('Authorization timed out');
          return;
        }

        // Poll for credentials
        const result = await this.pollForCredentials();

        if (result) {
          logger.info('Successfully received credentials from polling');
          this.stopPolling();

          // Broadcast verifying state
          this.broadcastAuthorizationProgress({
            elapsed,
            maxPollTime: MAX_POLL_TIME,
            phase: 'verifying',
          });

          // Validate state parameter
          if (result.state !== this.authRequestState) {
            logger.error(
              `Invalid state parameter: expected ${this.authRequestState}, received ${result.state}`,
            );
            this.broadcastAuthorizationFailed('Invalid state parameter');
            return;
          }

          // Exchange code for tokens
          const exchangeResult = await this.exchangeCodeForToken(result.code, this.codeVerifier!);

          if (exchangeResult.success) {
            logger.info('Authorization successful');
            this.broadcastAuthorizationSuccessful();
          } else {
            logger.warn(`Authorization failed: ${exchangeResult.error || 'Unknown error'}`);
            this.broadcastAuthorizationFailed(exchangeResult.error || 'Unknown error');
          }
        }
      } catch (error) {
        logger.error('Error during credential polling:', error);
        this.clearAuthorizationState();
        this.broadcastAuthorizationFailed(
          error instanceof LocalNetworkDeniedError
            ? AUTHORIZATION_LOCAL_NETWORK_DENIED
            : 'Polling error: ' + (error as Error).message,
        );
      }
    }, POLL_INTERVAL);
  }

  /**
   * Stop polling
   */
  private stopPolling() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  /**
   * Clear authorization state
   * Called before starting a new authorization flow or after authorization failure/timeout
   */
  private clearAuthorizationState() {
    logger.debug('Clearing authorization state');
    this.stopPolling();
    this.codeVerifier = null;
    this.authRequestState = null;
    this.cachedRemoteUrl = null;
    this.oidcBaseUrl = null;
  }

  /**
   * Start auto-refresh timer
   */
  private startAutoRefresh() {
    // Stop existing timer first
    this.stopAutoRefresh();

    const checkInterval = 2 * 60 * 1000; // Check every 2 minutes
    logger.debug('Starting auto-refresh timer');

    this.autoRefreshTimer = setInterval(async () => {
      try {
        if (!this.remoteServerConfigCtr.isTokenExpiringSoon(TOKEN_REFRESH_BUFFER)) {
          return;
        }
        const expiresAt = this.remoteServerConfigCtr.getTokenExpiresAt();
        logger.info(
          `Token is expiring soon, triggering auto-refresh. Expires at: ${expiresAt ? new Date(expiresAt).toISOString() : 'unknown'}`,
        );

        const result = await this.remoteServerConfigCtr.refreshAccessToken();
        if (result.success) {
          logger.info('Auto-refresh successful');
          this.broadcastTokenRefreshed();
        } else {
          logger.error(`Auto-refresh failed after retries: ${result.error}`);

          // Only clear tokens for non-retryable errors (e.g., invalid_grant)
          // The retry mechanism in RemoteServerConfigCtr already handles transient errors
          if (this.remoteServerConfigCtr.isNonRetryableError(result.error)) {
            logger.warn(
              'Non-retryable error detected, clearing tokens and requiring re-authorization',
            );
            this.stopAutoRefresh();
            await this.remoteServerConfigCtr.clearTokens();
            await this.remoteServerConfigCtr.setRemoteServerConfig({ active: false });
            this.broadcastAuthorizationRequired(
              `auto-refresh:non_retryable ${result.error ?? ''}`.trim(),
            );
          } else {
            // For other errors (after retries exhausted), log but don't clear tokens immediately
            // The next refresh cycle will retry
            logger.warn('Refresh failed but error may be transient, will retry on next cycle');
          }
        }
      } catch (error) {
        logger.error('Error during auto-refresh check:', error);
      }
    }, checkInterval);
  }

  /**
   * Stop auto-refresh timer
   */
  private stopAutoRefresh() {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
      logger.debug('Stopped auto-refresh timer');
    }
  }

  /**
   * Poll for credentials
   * Sends HTTP request directly to remote server
   */
  private async pollForCredentials(): Promise<{ code: string; state: string } | null> {
    if (!this.authRequestState || !this.cachedRemoteUrl) {
      return null;
    }

    try {
      // Use cached remote server URL
      const remoteUrl = this.cachedRemoteUrl;

      // Construct request URL
      const url = new URL('/oidc/handoff', remoteUrl);
      url.searchParams.set('id', this.authRequestState);
      url.searchParams.set('client', 'desktop');

      logger.debug(`Polling for credentials: ${url.toString()}`);

      // Use Electron net.fetch to respect system CA store (self-signed/private CA certs)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      setDesktopUserAgentHeader(headers);
      const response = await netFetch(url.toString(), { headers, method: 'GET' });

      // Check response status
      if (response.status === 404) {
        // Credentials not ready yet, this is normal
        return null;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      // Parse response data
      const data = (await response.json()) as {
        data: {
          id: string;
          payload: { code: string; state: string };
        };
        success: boolean;
      };

      if (data.success && data.data?.payload) {
        logger.debug('Successfully retrieved credentials from handoff');
        return {
          code: data.data.payload.code,
          state: data.data.payload.state,
        };
      }

      return null;
    } catch (error) {
      if (isLocalNetworkDenial(errorMessage(error), this.cachedRemoteUrl ?? undefined))
        throw new LocalNetworkDeniedError();
      logger.debug('Polling attempt failed (this is normal):', (error as Error).message);
      return null;
    }
  }

  /**
   * Refresh access token
   * This method includes retry mechanism via RemoteServerConfigCtr.refreshAccessToken()
   */
  async refreshAccessToken() {
    logger.info('Starting to refresh access token');
    try {
      // Call the centralized refresh logic in RemoteServerConfigCtr (includes retry)
      const result = await this.remoteServerConfigCtr.refreshAccessToken();

      if (result.success) {
        logger.info('Token refresh successful via AuthCtr call.');
        // Notify render process that token has been refreshed
        this.broadcastTokenRefreshed();
        // Restart auto-refresh timer with new expiration time
        this.startAutoRefresh();
        return { success: true };
      } else {
        logger.error(`Token refresh failed via AuthCtr call: ${result.error}`);

        // Only clear tokens for non-retryable errors (e.g., invalid_grant)
        if (this.remoteServerConfigCtr.isNonRetryableError(result.error)) {
          logger.warn(
            'Non-retryable error detected, clearing tokens and requiring re-authorization',
          );
          this.stopAutoRefresh();
          await this.remoteServerConfigCtr.clearTokens();
          await this.remoteServerConfigCtr.setRemoteServerConfig({ active: false });
          this.broadcastAuthorizationRequired(`refresh:non_retryable ${result.error ?? ''}`.trim());
        } else {
          // For transient errors, don't clear tokens - allow manual retry
          logger.warn('Refresh failed but error may be transient, tokens preserved for retry');
        }

        return { error: result.error, success: false };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Token refresh operation failed via AuthCtr:', errorMessage);

      // Only clear tokens for non-retryable errors
      if (this.remoteServerConfigCtr.isNonRetryableError(errorMessage)) {
        logger.warn('Non-retryable error in catch block, clearing tokens');
        this.stopAutoRefresh();
        await this.remoteServerConfigCtr.clearTokens();
        await this.remoteServerConfigCtr.setRemoteServerConfig({ active: false });
        this.broadcastAuthorizationRequired(`refresh:exception ${errorMessage}`);
      }

      return { error: errorMessage, success: false };
    }
  }

  /**
   * Exchange authorization code for token
   */
  private async exchangeCodeForToken(code: string, codeVerifier: string) {
    if (!this.cachedRemoteUrl || !this.oidcBaseUrl) {
      throw new Error('No cached remote URL available for token exchange');
    }

    const remoteUrl = this.cachedRemoteUrl;
    logger.info('Starting to exchange authorization code for token');
    try {
      const tokenUrl = `${this.oidcBaseUrl}/token`;
      logger.debug(`Constructed token exchange URL: ${tokenUrl}`);

      // Construct request body
      const body = querystring.stringify({
        client_id: 'lobehub-desktop',
        code,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
        redirect_uri: this.constructRedirectUri(remoteUrl),
      });

      logger.debug('Sending token exchange request');
      // Send request to get token
      const tokenHeaders: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      setDesktopUserAgentHeader(tokenHeaders);
      const response = await netFetch(tokenUrl, {
        body,
        headers: tokenHeaders,
        method: 'POST',
      });

      if (!response.ok) {
        // Try parsing the error response
        const errorData = await response.json().catch(() => ({}));
        const errorMessage = `Failed to get token: ${response.status} ${response.statusText} ${errorData.error_description || errorData.error || ''}`;
        logger.error(errorMessage);
        throw new Error(errorMessage);
      }

      let data;

      // Parse response
      try {
        data = await response.clone().json();
      } catch {
        const status = response.status;

        throw new Error(
          `Parse JSON failed, please check your server, response status: ${status}, detail:\n\n ${await response.text()} `,
        );
      }

      logger.debug('Successfully received token exchange response');

      // Ensure response contains necessary fields
      if (!data.access_token || !data.refresh_token) {
        logger.error('Invalid token response: missing access_token or refresh_token');
        throw new Error('Invalid token response: missing required fields');
      }

      // Save tokens
      logger.debug('Starting to save exchanged tokens');
      await this.remoteServerConfigCtr.saveTokens(
        data.access_token,
        data.refresh_token,
        data.expires_in,
      );
      logger.info('Successfully saved exchanged tokens');

      // Set server to active state
      logger.debug(`Setting remote server to active state: ${remoteUrl}`);
      await this.remoteServerConfigCtr.setRemoteServerConfig({ active: true });

      // Start auto-refresh timer
      this.startAutoRefresh();

      // Connect to device gateway after successful login
      this.connectGateway();

      return { success: true };
    } catch (error) {
      logger.error('Exchanging authorization code failed:', error);
      return { error: (error as Error).message, success: false };
    }
  }

  /**
   * Connect to device gateway (fire-and-forget). A sign-in may be another
   * account or another server, so whatever the previous login had open is
   * replaced rather than joined.
   */
  private connectGateway() {
    const gatewaySrv = this.app.getService(GatewayConnectionService);
    if (gatewaySrv) {
      logger.info('Triggering gateway connection after login');
      gatewaySrv.restart().catch((error) => {
        logger.error('Gateway connection after login failed:', error);
      });
    }
  }

  /**
   * Broadcast token refreshed event
   */
  private broadcastTokenRefreshed() {
    logger.debug('Broadcasting tokenRefreshed event to all windows');
    const allWindows = BrowserWindow.getAllWindows();

    for (const win of allWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send('tokenRefreshed');
      }
    }
  }

  /**
   * Broadcast authorization successful event
   */
  private broadcastAuthorizationSuccessful() {
    logger.debug('Broadcasting authorizationSuccessful event to all windows');
    const allWindows = BrowserWindow.getAllWindows();

    for (const win of allWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send('authorizationSuccessful');
      }
    }
  }

  /**
   * Broadcast authorization progress event
   */
  private broadcastAuthorizationProgress(progress: AuthorizationProgress) {
    // Avoid logging too frequently
    // logger.debug('Broadcasting authorizationProgress event');
    const allWindows = BrowserWindow.getAllWindows();

    for (const win of allWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send('authorizationProgress', progress);
      }
    }
  }

  /**
   * Broadcast authorization failed event
   */
  private broadcastAuthorizationFailed(error: string) {
    logger.debug(`Broadcasting authorizationFailed event to all windows, error: ${error}`);
    const allWindows = BrowserWindow.getAllWindows();

    for (const win of allWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send('authorizationFailed', { error });
      }
    }
  }

  /**
   * Broadcast authorization required event.
   * `reason` is a short tag (e.g. `refresh:invalid_grant`, `startup:non_retryable`)
   * recorded so the renderer can log why the Session Expired modal appeared.
   */
  private broadcastAuthorizationRequired(reason: string) {
    logger.info(`Broadcasting authorizationRequired event (reason=${reason})`);
    const allWindows = BrowserWindow.getAllWindows();

    for (const win of allWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send('authorizationRequired', { reason });
      }
    }
  }

  /**
   * Generate PKCE codeVerifier
   */
  private generateCodeVerifier(): string {
    logger.debug('Generating PKCE code verifier');
    // Generate a random string of at least 43 characters
    const verifier = crypto
      .randomBytes(32)
      .toString('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
    logger.debug('Generated code verifier (partial): ' + verifier.slice(0, 10) + '...'); // Avoid logging full sensitive info
    return verifier;
  }

  /**
   * Generate codeChallenge from codeVerifier (S256 method)
   */
  private async generateCodeChallenge(codeVerifier: string): Promise<string> {
    logger.debug('Generating PKCE code challenge (S256)');
    // Hash codeVerifier using SHA-256
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const digest = await crypto.subtle.digest('SHA-256', data.buffer);

    // Convert hash result to base64url encoding
    const challenge = Buffer.from(digest)
      .toString('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
    logger.debug('Generated code challenge (partial): ' + challenge.slice(0, 10) + '...'); // Avoid logging full sensitive info
    return challenge;
  }

  /**
   * Initialize after app is ready
   */
  afterAppReady() {
    logger.debug('AuthCtr initialized, checking for existing tokens');
    this.initializeAutoRefresh();
  }

  /**
   * Clean up all timers
   */
  cleanup() {
    logger.debug('Cleaning up AuthCtr timers');
    this.stopPolling();
    this.stopAutoRefresh();
  }

  /**
   * Initialize auto-refresh functionality
   * Checks for valid token at app startup and starts auto-refresh timer if token exists
   * Proactively refreshes the token only when it is expired or near expiry
   */
  private async initializeAutoRefresh() {
    try {
      const config = await this.remoteServerConfigCtr.getRemoteServerConfig();

      // Check if remote server is configured and active
      if (!(await this.remoteServerConfigCtr.isRemoteServerConfigured(config))) {
        logger.debug(
          'Remote server not active or configured, skipping auto-refresh initialization',
        );
        return;
      }

      // Check if valid access token exists
      const accessToken = await this.remoteServerConfigCtr.getAccessToken();
      if (!accessToken) {
        logger.debug('No access token found, skipping auto-refresh initialization');
        return;
      }

      // Check if token expiration time exists
      const expiresAt = this.remoteServerConfigCtr.getTokenExpiresAt();
      if (!expiresAt) {
        logger.debug('No token expiration time found, skipping auto-refresh initialization');
        return;
      }

      // Refresh proactively only when the token is actually near expiry. The access
      // token is long-lived; refreshing on every launch just multiplies refresh-token
      // rotations — and the chance of a lost-response logout — for no benefit.
      if (this.remoteServerConfigCtr.isTokenExpiringSoon(TOKEN_REFRESH_BUFFER)) {
        logger.info('Token is expired or expiring soon, refreshing on startup');
        await this.performProactiveRefresh();
        return;
      }

      // Start auto-refresh timer
      logger.info(
        `Token is valid, starting auto-refresh timer. Token expires at: ${new Date(expiresAt).toISOString()}`,
      );
      this.startAutoRefresh();
    } catch (error) {
      logger.error('Error during auto-refresh initialization:', error);
    }
  }

  /**
   * Perform proactive token refresh (used on startup and app activation)
   */
  private async performProactiveRefresh(): Promise<void> {
    const refreshResult = await this.remoteServerConfigCtr.refreshAccessToken();
    if (refreshResult.success) {
      logger.info('Proactive token refresh successful');
      this.broadcastTokenRefreshed();
      this.startAutoRefresh();
    } else {
      logger.error(`Proactive token refresh failed: ${refreshResult.error}`);

      // Only clear token for non-retryable errors
      if (this.remoteServerConfigCtr.isNonRetryableError(refreshResult.error)) {
        logger.warn('Non-retryable error during proactive refresh, clearing tokens');
        await this.remoteServerConfigCtr.clearTokens();
        await this.remoteServerConfigCtr.setRemoteServerConfig({ active: false });
        this.broadcastAuthorizationRequired(
          `startup:non_retryable ${refreshResult.error ?? ''}`.trim(),
        );
      } else {
        // For transient errors, still start auto-refresh timer to retry later
        logger.warn('Transient error during proactive refresh, will retry via auto-refresh');
        this.startAutoRefresh();
      }
    }
  }

  /**
   * Handle app activation event (e.g., Mac dock click, window focus)
   * Proactively refresh token if it is expired or near expiry
   */
  async onAppActivate(): Promise<void> {
    logger.debug('App activated, checking if token refresh is needed');

    try {
      const config = await this.remoteServerConfigCtr.getRemoteServerConfig();

      // Check if remote server is configured and active
      if (!(await this.remoteServerConfigCtr.isRemoteServerConfigured(config))) {
        logger.debug('Remote server not active, skipping activation refresh');
        return;
      }

      // Check if valid access token exists
      const accessToken = await this.remoteServerConfigCtr.getAccessToken();
      if (!accessToken) {
        logger.debug('No access token found, skipping activation refresh');
        return;
      }

      // Refresh only when the token is actually near expiry (see initializeAutoRefresh).
      if (this.remoteServerConfigCtr.isTokenExpiringSoon(TOKEN_REFRESH_BUFFER)) {
        logger.info('Token is expiring soon on app activation, refreshing token');
        await this.performProactiveRefresh();
      } else {
        logger.debug('Token is still valid, skipping activation refresh');
      }
    } catch (error) {
      logger.error('Error during app activation refresh check:', error);
    }
  }
}
