import fs from 'node:fs/promises';
import path from 'node:path';

export interface RcDeviceInfo {
  buttons?: string[];
  category?: string;
  driver: string;
  foldable?: boolean;
  model: string;
  name: string;
  osBuild?: string;
  osVersion?: string;
  platform: string;
  screenHeight?: number;
  screenWidth?: number;
  state: string;
  unfoldedScreenHeight?: number;
  unfoldedScreenWidth?: number;
}

export interface RcDeviceInstallResult {
  bundleID?: string;
  launched?: boolean;
  output?: string;
}

export interface RcDeviceStreamSession {
  controlURL?: string;
  mcpURL?: string;
  port: number;
  transport: string;
  viewURL?: string;
  webrtcURL?: string;
}

export interface RcDeviceClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  token?: string;
}

export class RcDeviceClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly token?: string;

  constructor(options: RcDeviceClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async fetchInfo(): Promise<RcDeviceInfo> {
    return this.requestJson<RcDeviceInfo>('GET', '/info');
  }

  async installApp(
    appPathOrUrl: string,
    opts?: { bundleId?: string; launch?: boolean },
  ): Promise<RcDeviceInstallResult> {
    if (appPathOrUrl.startsWith('http://') || appPathOrUrl.startsWith('https://')) {
      return this.requestJson<RcDeviceInstallResult>('POST', '/apps/install', {
        bundleID: opts?.bundleId,
        launch: Boolean(opts?.launch),
        sourceURL: appPathOrUrl,
      });
    }

    const bytes = await fs.readFile(appPathOrUrl);
    const filename = path.basename(appPathOrUrl);
    const params = new URLSearchParams({ filename });
    if (opts?.bundleId) params.set('bundleID', opts.bundleId);
    if (opts?.launch) params.set('launch', 'true');

    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetchImpl(`${this.baseUrl}/apps/install?${params.toString()}`, {
      body: bytes,
      headers,
      method: 'PUT',
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Device install failed (${res.status}): ${text.trim()}`);
    }
    return text ? (JSON.parse(text) as RcDeviceInstallResult) : {};
  }

  async launchApp(bundleID: string, args?: string[]): Promise<void> {
    await this.requestJson('POST', '/apps/launch', { args, bundleID });
  }

  async tap(req: { target?: string; x?: number; y?: number }): Promise<void> {
    await this.requestJson('POST', '/input/tap', req);
  }

  async swipe(req: {
    direction?: string;
    fromX?: number;
    fromY?: number;
    toX?: number;
    toY?: number;
  }): Promise<void> {
    await this.requestJson('POST', '/input/swipe', req);
  }

  async typeText(text: string, target?: string): Promise<void> {
    await this.requestJson('POST', '/input/type', { target, text });
  }

  async pressButton(button: string, durationMs?: number): Promise<void> {
    await this.requestJson('POST', '/input/button', { button, durationMs });
  }

  async setFold(req: { angle?: number; posture?: string }): Promise<void> {
    await this.requestJson('POST', '/input/fold', req);
  }

  async captureScreenshot(): Promise<Uint8Array> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetchImpl(`${this.baseUrl}/screenshot`, {
      headers,
      method: 'GET',
    });
    if (!res.ok) {
      throw new Error(`Device screenshot failed (${res.status}): ${(await res.text()).trim()}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async captureSnapshot(): Promise<string> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetchImpl(`${this.baseUrl}/snapshot`, {
      headers,
      method: 'GET',
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Device snapshot failed (${res.status}): ${text.trim()}`);
    }
    return text;
  }

  async fetchStreamSession(): Promise<RcDeviceStreamSession> {
    return this.requestJson<RcDeviceStreamSession>('GET', '/stream/session');
  }

  private async requestJson<T = void>(method: string, route: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await this.fetchImpl(`${this.baseUrl}${route}`, {
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers,
      method,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Device ${method} ${route} failed (${res.status}): ${text.trim()}`);
    }
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }
}
