/**
 * CLI-side types for Cloud managed device procedures (`device.*` on `/trpc/lambda`).
 *
 * Open-source `LambdaRouter` does not include the Cloud `businessDeviceRouter` procedures,
 * so the CLI types them here (mirroring `channelCli.ts`).
 *
 * TODO: Migrate from Cloud tRPC `device.*` procedures to dedicated managed-device extra/public API
 * once available.
 */
import type { ManagedDevicePhase } from './managedDevice';

export type ManagedDeviceCliScope = 'personal' | 'workspace';

export type ManagedDeviceSizePreset = 'small' | 'medium' | 'large';

export interface ManagedDeviceCustomLimits {
  cpu: string;
  memory: string;
  storage?: string;
}

export interface CloudDeviceClassOption {
  allowed: boolean;
  description?: string;
  displayName: string;
  name: string;
  reasons: string[];
}

export interface CloudDeviceSizePresetOption {
  allowed: boolean;
  cpuCores: number;
  hourlyUsd: number;
  id: ManagedDeviceSizePreset;
  memoryGiB: number;
  reasons: string[];
  requiredPlan?: string;
  storageGiB: number;
}

export interface CloudDeviceCustomBounds {
  maxCpu: number;
  maxMemoryGiB: number;
  minCpu: number;
  minMemoryGiB: number;
}

export interface CloudDeviceComputeOptions {
  customBounds: CloudDeviceCustomBounds;
  presets: CloudDeviceSizePresetOption[];
}

export interface CloudDeviceOptionsData {
  canCreate: boolean;
  compute?: CloudDeviceComputeOptions;
  deviceClasses: CloudDeviceClassOption[];
  fundsExhausted: boolean;
  nextDeviceNumber: number;
  quota: {
    activeCount?: number;
    maxConcurrent?: number;
    maxDevices?: number;
    runningCount?: number;
    [key: string]: unknown;
  };
}

export interface CloudDeviceResizeCurrentSpec {
  cpuCores: number;
  deviceClass: string;
  hourlyUsd?: number;
  memoryGiB: number;
  phase?: ManagedDevicePhase;
  preset?: ManagedDeviceSizePreset;
  storageGiB: number;
}

export interface CloudDeviceResizeOptionsData {
  codingPlanId?: string;
  codingPlanLocked: boolean;
  current: CloudDeviceResizeCurrentSpec;
  customBounds: CloudDeviceCustomBounds;
  presets: CloudDeviceSizePresetOption[];
  storage: {
    maxGiB: number;
  };
}

export interface CreateCloudDeviceInput {
  deviceClass: string;
  displayName: string;
  limits?: ManagedDeviceCustomLimits;
  requestId: string;
  scope: ManagedDeviceCliScope;
  size?: ManagedDeviceSizePreset;
  visibility?: 'private' | 'public';
}

export interface CreateCloudDeviceResult {
  data: {
    deviceId: string;
    friendlyName: string;
  };
  message: string;
  success: true;
}

export interface ResizeCloudDeviceInput {
  deviceId: string;
  extraStorageGiB?: number;
  limits?: ManagedDeviceCustomLimits;
  scope: ManagedDeviceCliScope;
  size?: ManagedDeviceSizePreset;
  storageGiB?: number;
}

export interface ResizeCloudDeviceResult {
  data: {
    deviceId: string;
    limits: Record<string, string>;
    size?: ManagedDeviceSizePreset;
  };
  message: string;
  success: true;
}

export interface ManagedDeviceCliApi {
  createCloudDevice: {
    mutate: (input: CreateCloudDeviceInput) => Promise<CreateCloudDeviceResult>;
  };
  getCloudDeviceAvailability: {
    query: (input?: { scope: ManagedDeviceCliScope }) => Promise<{
      allowed: boolean;
      available: boolean;
      planRequired: boolean;
    }>;
  };
  getCloudDeviceOptions: {
    query: (input: { scope: ManagedDeviceCliScope }) => Promise<{
      available: boolean;
      data?: CloudDeviceOptionsData;
      success: true;
    }>;
  };
  getCloudDeviceResizeOptions: {
    query: (input: { deviceId: string; scope: ManagedDeviceCliScope }) => Promise<{
      data: CloudDeviceResizeOptionsData;
      success: true;
    }>;
  };
  getCloudDeviceUsageSummary: {
    query: (input: { scope: ManagedDeviceCliScope }) => Promise<{
      available: boolean;
      data?: Record<string, unknown>;
      success: true;
    }>;
  };
  resizeCloudDevice: {
    mutate: (input: ResizeCloudDeviceInput) => Promise<ResizeCloudDeviceResult>;
  };
}
