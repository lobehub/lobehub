import { type BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { RemoteDeviceApiName, RemoteDeviceIdentifier } from './types';

export const RemoteDeviceManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        'List all online desktop devices belonging to the current user. Returns device IDs, hostnames, platform, and connection status.',
      name: RemoteDeviceApiName.listOnlineDevices,
      parameters: {
        properties: {},
        type: 'object',
      },
    },
    {
      description:
        'Activate a specific desktop device by its ID. Once activated, the Local System tool becomes available for file operations and shell commands on that device.',
      name: RemoteDeviceApiName.activateDevice,
      parameters: {
        properties: {
          deviceId: {
            description: 'The unique identifier of the device to activate',
            type: 'string',
          },
        },
        required: ['deviceId'],
        type: 'object',
      },
    },
    {
      description:
        'Inspect the read-only build status of a Managed Cloud Device environment build belonging to the current user or workspace. Returns phase, step progress, failedStep, errorMessage, cacheStats, and phaseDurations without exposing secrets.',
      name: RemoteDeviceApiName.getEnvironmentBuildStatus,
      parameters: {
        properties: {
          buildId: {
            description: 'The unique identifier of the environment build to inspect',
            type: 'string',
          },
        },
        required: ['buildId'],
        type: 'object',
      },
    },
    {
      description:
        'Read incremental or archived logs for a Managed Cloud Device environment build belonging to the current user or workspace. Supports byte offset pagination via logOffset and limitBytes.',
      name: RemoteDeviceApiName.getEnvironmentBuildLogs,
      parameters: {
        properties: {
          buildId: {
            description: 'The unique identifier of the environment build to read logs from',
            type: 'string',
          },
          limitBytes: {
            description: 'Maximum number of log bytes to return in this chunk (optional)',
            type: 'number',
          },
          logOffset: {
            description: 'Numeric byte offset to resume reading logs from (optional)',
            type: 'string',
          },
        },
        required: ['buildId'],
        type: 'object',
      },
    },
  ],
  humanIntervention: 'never',
  identifier: RemoteDeviceIdentifier,
  meta: {
    avatar: '🖥️',
    description: 'Discover and manage remote desktop device connections',
    readme:
      'Manage connections to your desktop devices. List online devices, activate a device for remote operations, and check connection status.',
    title: 'Remote Device',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
