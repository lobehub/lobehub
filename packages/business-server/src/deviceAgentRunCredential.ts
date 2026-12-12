import type { AgentRunCredential } from '@lobechat/types';

import type { ManagedDeviceScope } from './managedDevice';

/**
 * Credentials a deployment hands individual agent runs on devices. The
 * open-source build supplies none; a deployment that does overrides this
 * module through its own `@/business/server/...` mapping.
 */

/** An agent run about to be dispatched to a device. */
export interface DeviceAgentRunCredentialRequest extends ManagedDeviceScope {
  /**
   * The deployment-supplied account the run's topic chose for this device
   * (`ChatTopicMetadata.heteroRunAccount`), or the agent's default for it.
   * Opaque here: the deployment validates it against the run's owner and the
   * device, and ignores one it does not recognize.
   */
  accountId?: string;
  agentId?: string;
  /** The heterogeneous agent type, e.g. `claude-code`. */
  agentType: string;
  /** `devices.deviceId` the run is dispatched to. */
  deviceId: string;
  /**
   * The operation the run belongs to, so a credential can be bound to this
   * run alone (for example a run token for a model relay that expires with it).
   */
  operationId: string;
}

/**
 * A credential the deployment supplies for one agent run, sent with the run
 * request instead of being installed on the device: the device uses it for
 * that run only and does not store it. `undefined` leaves the device on
 * whatever login it has. A rejection fails the dispatch.
 */
export const resolveDeviceAgentRunCredential = async (
  _request: DeviceAgentRunCredentialRequest,
): Promise<AgentRunCredential | undefined> => undefined;

/** An agent's runs on one device, asked on each dispatch there. */
export interface DeviceAgentRunAccountDefaultRequest extends ManagedDeviceScope {
  agentId: string;
  /** The heterogeneous agent type, e.g. `claude-code`. */
  agentType: string;
  /** `devices.deviceId` the run is dispatched to. */
  deviceId: string;
}

/**
 * The deployment-supplied account an agent's runs on a device default to, so
 * a topic's first run there can record it (`ChatTopicMetadata.heteroRunAccount`).
 * `null` defaults to the device's own login (an agent with no default of its
 * own), and a choice the topic already holds is used. `undefined` means the
 * deployment supplies no account to this run at all (another device kind or
 * agent type): the topic is not read or written, and a choice it holds does
 * not apply. The open-source build supplies none.
 */
export const resolveDeviceAgentRunAccountDefault = async (
  _request: DeviceAgentRunAccountDefaultRequest,
): Promise<string | null | undefined> => undefined;
