import {
  type DeviceRpcResult,
  type DeviceStatusResult,
  type DeviceSystemInfo,
  type DeviceToolCallResult,
  type GatewayDevice,
  GatewayHttpClient,
} from '@lobechat/device-gateway-client';

import { patientFetch } from '@/server/modules/ModelRuntime/connectionLimits';

/** The machine an evaluation's task runs on. `scripts/evalEntry/run.ts` names it as well. */
export const EVAL_DEVICE_ID = 'eval-local-system';

const QUERY_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
/** The tool enforces its own timeout; this is only for a program that is gone. */
const TIMEOUT_PADDING_MS = 15_000;

/**
 * Evaluations only (`EVAL_LOCAL_SYSTEM_URL`): local-system runs in the task's container, and LobeHub calls
 * it directly. There is one machine, always online, and no gateway, login or connected client.
 */
export class EvalLocalSystemClient extends GatewayHttpClient {
  private readonly connectedAt = Date.now();

  constructor(private readonly url: string) {
    super({ gatewayUrl: url, serviceToken: '' });
  }

  override async queryDeviceStatus(): Promise<DeviceStatusResult> {
    return { deviceCount: 1, online: true };
  }

  override async queryDeviceList(_userId: string, workspaceId?: string): Promise<GatewayDevice[]> {
    if (workspaceId) return [];
    const { connectedAt } = this;
    return [
      {
        channels: [{ channel: 'cli', connectedAt, connectionId: EVAL_DEVICE_ID }],
        connectedAt,
        deviceId: EVAL_DEVICE_ID,
        hostname: EVAL_DEVICE_ID,
        platform: 'linux',
      },
    ];
  }

  override async getDeviceSystemInfo() {
    const { systemInfo } = await this.call<{ systemInfo: DeviceSystemInfo }>(
      '/system-info',
      {},
      QUERY_TIMEOUT_MS,
    );
    return { success: true, systemInfo };
  }

  override executeToolCall(
    params: { timeout?: number },
    { apiName, arguments: args }: { apiName: string; arguments: string; identifier: string },
  ): Promise<DeviceToolCallResult> {
    const { timeout } = params;
    return this.call(
      '/tool-call',
      { apiName, arguments: args, timeout },
      (timeout ?? CALL_TIMEOUT_MS) + TIMEOUT_PADDING_MS,
    );
  }

  override invokeRpc<T = unknown>(
    params: { timeout?: number },
    rpc: { method: string; params?: unknown },
  ): Promise<DeviceRpcResult<T>> {
    return this.call('/rpc', rpc, (params.timeout ?? CALL_TIMEOUT_MS) + TIMEOUT_PADDING_MS);
  }

  private async call<T>(path: string, body: unknown, timeout: number): Promise<T> {
    const response = await patientFetch(`${this.url}${path}`, {
      body: JSON.stringify(body),
      method: 'POST',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`The task's local-system answered ${response.status}`);
    return response.json();
  }
}
