import { getLobeIconCDN } from '@lobehub/icons/es/features/getLobeIconCDN';

import type { ExternalAgentType, HeterogeneousAgentType } from './config';
import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  HETEROGENEOUS_AGENT_CONFIGS,
  isExternalAgentType,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from './config';

/**
 * React-free agent-creation contract shared by the Web "Connect agent" wizard
 * and `lh agent connect`, so both create the same agent row for the same pick.
 * Import it from `@lobechat/heterogeneous-agents/connectAgent`.
 */

export const DROID_AVATAR_URL = 'https://factory.ai/favicon.svg';

export const getHeterogeneousAgentAvatar = (iconId: string) =>
  iconId === 'Droid'
    ? DROID_AVATAR_URL
    : getLobeIconCDN(iconId, {
        cdn: 'aliyun',
        format: 'avatar',
      });

/**
 * One connectable agent. `kind` mirrors the domain split: `cli` agents use
 * stream adapters, `runtime` agents are LobeHub-shipped local runtimes, and
 * `external` agents bring their own runtime and run one turn at a time on a
 * device — the built-in presets (OpenClaw, Hermes) and the agents a person
 * registered on that device (`type: 'external'` plus `externalAgentId`).
 */
export interface ConnectableAgentDescriptor {
  /** CDN avatar to stamp on created cli agents (external agents use their own profile's). */
  avatar?: string;
  /** Spawn command — cli and runtime providers. */
  command?: string;
  /** Registry id of an agent registered on the device (`type: 'external'` only). */
  externalAgentId?: string;
  kind: 'cli' | 'external' | 'runtime';
  title: string;
  type: HeterogeneousAgentType;
}

export const CONNECTABLE_AGENT_DESCRIPTORS: ConnectableAgentDescriptor[] = [
  ...HETEROGENEOUS_AGENT_CONFIGS.map((config) => ({
    avatar: getHeterogeneousAgentAvatar(config.iconId),
    command: config.defaultCommand,
    kind: 'cli' as const,
    title: config.title,
    type: config.type,
  })),
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map((config) => ({
    avatar: getHeterogeneousAgentAvatar(config.iconId),
    command: config.defaultCommand,
    kind: 'runtime' as const,
    title: config.title,
    type: config.type,
  })),
  ...EXTERNAL_AGENT_CONFIGS.map((config) => ({
    kind: 'external' as const,
    title: config.title,
    type: config.type,
  })),
];

export const getConnectableAgentDescriptor = (type: string) =>
  CONNECTABLE_AGENT_DESCRIPTORS.find((descriptor) => descriptor.type === type);

export interface ConnectAgentProfile {
  avatar?: string;
  description?: string;
  title?: string;
}

export type ConnectAgentTarget =
  { deviceId: string; kind: 'device' } | { deviceId?: string; kind: 'local' };

export interface BuildConnectAgentConfigOptions {
  overrides?: ConnectAgentProfile & { name?: string };
  profile?: ConnectAgentProfile;
  provider: ConnectableAgentDescriptor;
  target: ConnectAgentTarget;
}

/**
 * A registered external agent as a connectable row, for the wizard, the driver switch and
 * `lh agent connect` alike.
 */
export const registeredExternalAgentDescriptor = (listing: {
  avatar?: string;
  id: string;
  title: string;
}): ConnectableAgentDescriptor => ({
  avatar: listing.avatar,
  externalAgentId: listing.id,
  kind: 'external',
  title: listing.title,
  type: CUSTOM_EXTERNAL_AGENT_TYPE,
});

export const buildExternalAgencyConfig = (
  type: ExternalAgentType,
  target: ConnectAgentTarget,
  externalAgentId?: string,
) => ({
  // External agents always dispatch through the gateway, and `resolveExecutionPlan`
  // ignores `boundDeviceId` when `executionTarget === 'local'` for them. Pin to
  // `device` whenever a concrete deviceId is known.
  ...(target.deviceId
    ? { boundDeviceId: target.deviceId, executionTarget: 'device' as const }
    : undefined),
  heterogeneousProvider: { ...(externalAgentId && { externalAgentId }), type },
});

/** @deprecated Use `buildExternalAgencyConfig`. */
export const buildPlatformAgencyConfig = buildExternalAgencyConfig;

export const buildConnectAgentConfig = ({
  overrides,
  profile,
  provider,
  target,
}: BuildConnectAgentConfigOptions) => {
  const name = overrides?.name?.trim() || undefined;

  if (provider.kind === 'external' && isExternalAgentType(provider.type)) {
    return {
      agencyConfig: buildExternalAgencyConfig(provider.type, target, provider.externalAgentId),
      avatar: overrides?.avatar || profile?.avatar || undefined,
      description: (overrides?.description ?? profile?.description)?.trim() || undefined,
      name,
      // Same stamp as the CLI branch below: readers that attribute a run by the
      // agent's provider (topic model snapshot, agent list, message tags) must
      // see the external agent's type, not the inherited default chat provider.
      provider: provider.type,
      title: overrides?.title?.trim() || profile?.title || provider.title,
    };
  }

  // A runtime's command is only what the scan probes; launch resolves it itself.
  const command = provider.kind === 'cli' ? provider.command : undefined;
  const base = {
    avatar: overrides?.avatar || provider.avatar,
    description: overrides?.description?.trim() || undefined,
    name,
    provider: provider.type,
    systemRole: '',
    title: overrides?.title?.trim() || provider.title,
  };

  if (target.kind === 'device') {
    return {
      ...base,
      agencyConfig: {
        boundDeviceId: target.deviceId,
        executionTarget: 'device' as const,
        heterogeneousProvider: { command, type: provider.type },
      },
    };
  }

  // Store `local` with the desktop's own `boundDeviceId` (mirroring `useSelectExecutionTarget`)
  // so 1-on-1 desktop chat keeps fast in-process IPC while server-dispatched runs (Channels,
  // group conversations, web, scheduled tasks) route back to this computer via the gateway.
  if (target.deviceId) {
    return {
      ...base,
      agencyConfig: {
        boundDeviceId: target.deviceId,
        executionTarget: 'local' as const,
        heterogeneousProvider: { command, type: provider.type },
      },
    };
  }

  return {
    ...base,
    agencyConfig: {
      heterogeneousProvider: { command, type: provider.type },
    },
  };
};

/**
 * Default name of a connected agent: the product title, owner-prefixed for a
 * workspace agent members can see ("Arvin’s Codex"), so a shared sidebar tells
 * apart the same CLI connected by different people.
 */
export const connectedAgentDefaultName = ({
  ownerName,
  productTitle,
  visibility,
  workspaceId,
}: {
  ownerName?: string | null;
  productTitle?: string;
  visibility?: 'private' | 'public';
  workspaceId?: string | null;
}): string | undefined => {
  const product = productTitle?.trim();
  if (!product) return undefined;
  if (!workspaceId || visibility === 'private') return product;

  const owner = ownerName?.trim();
  return owner ? `${owner}’s ${product}` : product;
};
