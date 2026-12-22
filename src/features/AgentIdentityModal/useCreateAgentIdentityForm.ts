import { isDesktop, randomAgentName } from '@lobechat/const';
import { getAgentAvatarTraits, stringifyAgentAvatar } from '@lobehub/ui';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useBusinessCreateAgentCloudHost } from '@/business/client/hooks/useBusinessCreateAgentCloudHost';
import { cacheScope } from '@/libs/replica';
import { agentService } from '@/services/agent';
import { gatewayConnectionService } from '@/services/electron/gatewayConnection';
import { useAgentStore } from '@/store/agent';
import { useElectronStore } from '@/store/electron';
import { useFileStore } from '@/store/file';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useUserStore } from '@/store/user';

import {
  type CreateAgentDevice,
  createAgentDeviceAgencyConfig,
  type PreboundAgentDevice,
} from './createDevice';

/** Uploaded avatars go through a server action, which caps the body at 1MB. */
export const MAX_AVATAR_SIZE = 1024 * 1024;

/**
 * What the form decided about the new agent, for the caller to pick where it
 * lands. `device` is where the agent runs now: a cloud host pick whose
 * provisioning the user left reports `none`, as the agent is then chat-only.
 */
export interface CreatedAgentIdentity {
  device: CreateAgentDevice | 'device';
}

export interface UseCreateAgentIdentityFormOptions {
  /** Bind the new agent directly to an existing device instead of offering the radio picker. */
  boundDevice?: PreboundAgentDevice;
  groupId?: string;
  onCreated: (agentId: string, created: CreatedAgentIdentity) => void;
  visibility?: 'private' | 'public';
}

const drawInitialAvatar = () => {
  const seed = Math.random().toString(36).slice(2, 10);
  const { color, shape } = getAgentAvatarTraits(seed);
  return stringifyAgentAvatar({ color, shape });
};

const drawInitialName = () => {
  const locale = globalGeneralSelectors.currentLanguage(useGlobalStore.getState());
  const takenNames = homeAgentListSelectors
    .allAgents(useHomeStore.getState())
    .map((agent) => agent.name)
    .filter((name): name is string => !!name);

  return randomAgentName(locale, takenNames);
};

/**
 * This desktop's gateway device id, to pin a `local` pick to this machine.
 * Undefined off the desktop app, or when the gateway has not answered yet: the
 * pick is then stored as plain `local`, which the desktop still runs in-process.
 */
const resolveLocalDeviceId = async (): Promise<string | undefined> => {
  if (!isDesktop) return undefined;
  const cached = useElectronStore.getState().gatewayDeviceInfo?.deviceId;
  if (cached) return cached;
  try {
    return (await gatewayConnectionService.getDeviceInfo())?.deviceId;
  } catch {
    return undefined;
  }
};

/**
 * A `local` pick on a workspace agent binds this member's own machine, which
 * the workspace-shared config may not reference (the server rejects it). It
 * goes into the member's per-workspace override instead, as the chat-input
 * switcher does.
 */
const isWorkspaceLocalDevice = (device: CreateAgentDevice) =>
  device === 'local' && !!getActiveWorkspaceId();

const isWorkspacePrivatePreboundOnPublicAgent = (
  boundDevice: PreboundAgentDevice | undefined,
  visibility: 'private' | 'public' | undefined,
) => boundDevice?.visibility === 'private' && visibility === 'public' && !!getActiveWorkspaceId();

/**
 * Drives the create-agent form: avatar, the identity fields the edit form has,
 * and the device the agent runs on, which is written with the create itself.
 *
 * The slug is optional — left empty, the server generates one. A custom slug
 * can only be validated against an existing agent (`updateAgentSlug`), so it is
 * applied right after the create. When it is rejected the form stays open with
 * the reason, and the next submit updates the agent already created instead of
 * creating a second one.
 */
export const useCreateAgentIdentityForm = ({
  boundDevice,
  groupId,
  onCreated,
  visibility,
}: UseCreateAgentIdentityFormOptions) => {
  const { t } = useTranslation('setting');
  const cloudHost = useBusinessCreateAgentCloudHost();

  const createAgent = useAgentStore((s) => s.createAgent);
  const refreshAgentConfig = useAgentStore((s) => s.internal_refreshAgentConfig);
  const confirmAgentSlug = useAgentStore((s) => s.internal_confirmAgentSlug);
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const updateAgentMeta = useHomeStore((s) => s.updateAgentMeta);
  const refreshAgentList = useHomeStore((s) => s.refreshAgentList);
  const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);

  // Drawn once when the form opens and persisted on submit so the created agent
  // keeps the exact character shown in the modal.
  const [initialAvatar] = useState(drawInitialAvatar);
  const [avatar, setAvatarState] = useState<string>(initialAvatar);
  const [initialName] = useState(drawInitialName);
  const [chosenName, setName] = useState<string>();
  const name = chosenName ?? initialName;
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [slug, setSlug] = useState('');
  const [device, setDevice] = useState<CreateAgentDevice>(isDesktop ? 'local' : 'auto');
  const [createdAgentId, setCreatedAgentId] = useState<string>();
  const [createdVisibility, setCreatedVisibility] = useState<'private' | 'public'>();
  const [createdDevice, setCreatedDevice] = useState<CreateAgentDevice | 'device'>();
  // The cloud host already created for this agent: a bind that failed is retried
  // on the next submit instead of asking for a second host.
  const provisionedDeviceIdRef = useRef<string>(undefined);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const setAvatar = (next?: string) => {
    setAvatarState(next || initialAvatar);
  };

  /** Resolves to the reason the image was not applied, for the caller to show under the picker. */
  const uploadAvatar = async (file: File): Promise<'failed' | 'tooLarge' | void> => {
    if (file.size > MAX_AVATAR_SIZE) return 'tooLarge';

    setUploading(true);
    try {
      const result = await uploadWithProgress({ file, owner: { kind: 'agent', type: 'avatar' } });
      // The upload store resolves without a URL when the upload fails.
      if (!result?.url) return 'failed';
      setAvatar(result.url);
    } catch (error) {
      console.error('[AgentIdentity] Avatar upload failed:', error);
      return 'failed';
    } finally {
      setUploading(false);
    }
  };

  /**
   * Provision the cloud host for an agent that exists and bind it. Resolves to
   * where the agent runs afterwards: the device the agent was saved with (or
   * `auto`) when the user left the provisioning without a host.
   */
  const provisionCloudHost = async (agentId: string): Promise<CreateAgentDevice | 'device'> => {
    const deviceId =
      provisionedDeviceIdRef.current ??
      (await cloudHost.provision?.({ agentId, name: name.trim(), visibility }));
    if (!deviceId) {
      const landed = createdDevice ?? 'auto';
      setCreatedDevice(landed);
      return landed;
    }
    provisionedDeviceIdRef.current = deviceId;
    await updateAgentConfigById(
      agentId,
      { agencyConfig: createAgentDeviceAgencyConfig('cloudHost', deviceId) },
      { rethrow: true },
    );
    setCreatedDevice('cloudHost');
    return 'cloudHost';
  };

  /** Write the device pick onto an agent that already exists. */
  const persistDevice = async (agentId: string) => {
    const agencyConfig = createAgentDeviceAgencyConfig(
      device,
      device === 'local' ? await resolveLocalDeviceId() : undefined,
    );
    if (isWorkspaceLocalDevice(device)) {
      const { updateWorkspaceUserPreference, workspaceUserPreference } = useUserStore.getState();
      const overrides = workspaceUserPreference.agentDeviceOverrides;
      await updateWorkspaceUserPreference({
        agentDeviceOverrides: {
          ...overrides,
          [agentId]: { ...overrides?.[agentId], ...agencyConfig },
        },
      });
    } else {
      await updateAgentConfigById(agentId, { agencyConfig }, { rethrow: true });
    }
    setCreatedDevice(device);
  };

  const submit = async () => {
    if (saving || uploading) return;
    setSaving(true);
    try {
      const meta = {
        avatar,
        description: description.trim(),
        name: name.trim(),
        title: title.trim(),
      };

      let agentId = createdAgentId;
      if (agentId) {
        await updateAgentMeta(agentId, meta);
        // The visibility may have changed while the form stayed open for a
        // rejected slug; the retry must not keep the first choice.
        if (visibility && visibility !== createdVisibility) {
          await agentService.setAgentVisibility(agentId, visibility);
          setCreatedVisibility(visibility);
        }
        if (!boundDevice && device !== createdDevice && device !== 'cloudHost') {
          await persistDevice(agentId);
        }
      } else {
        // The device is part of the create itself, so the agent never exists
        // without it; only a member's own machine has to follow in a second
        // write, to the member's override. A cloud host is provisioned once
        // the agent it is for exists (below, after the slug), so the agent is
        // created chat-only: an unset target would fall back to a machine.
        const workspaceLocal = !boundDevice && isWorkspaceLocalDevice(device);
        const workspacePrivateOverride = isWorkspacePrivatePreboundOnPublicAgent(
          boundDevice,
          visibility,
        );
        const agencyConfig = boundDevice
          ? workspacePrivateOverride
            ? undefined
            : { boundDeviceId: boundDevice.deviceId, executionTarget: 'device' as const }
          : workspaceLocal
            ? undefined
            : createAgentDeviceAgencyConfig(
                device,
                device === 'local' ? await resolveLocalDeviceId() : undefined,
              );
        ({ agentId } = await createAgent({
          config: agencyConfig ? { ...meta, agencyConfig } : meta,
          groupId,
          visibility,
        }));
        setCreatedAgentId(agentId);
        setCreatedVisibility(visibility);
        if (boundDevice) {
          if (workspacePrivateOverride) {
            const { updateWorkspaceUserPreference, workspaceUserPreference } =
              useUserStore.getState();
            const overrides = workspaceUserPreference.agentDeviceOverrides;
            await updateWorkspaceUserPreference({
              agentDeviceOverrides: {
                ...overrides,
                [agentId]: {
                  ...overrides?.[agentId],
                  boundDeviceId: boundDevice.deviceId,
                  executionTarget: 'device',
                },
              },
            });
          }
          setCreatedDevice('device');
        } else if (workspaceLocal) await persistDevice(agentId);
        else if (device !== 'cloudHost') setCreatedDevice(device);
      }

      const nextSlug = slug.trim().toLowerCase();
      if (nextSlug) {
        const scope = cacheScope.get();
        const result = await agentService.updateAgentSlug(agentId, nextSlug);
        if (!result.success) {
          setError(t(`settingAgent.slug.error.${result.reason ?? 'invalid'}`));
          // The agent exists already; keep the sidebar honest while the user fixes the slug.
          void refreshAgentList();
          return;
        }
        confirmAgentSlug(agentId, nextSlug, { scope });
        await refreshAgentConfig(agentId);
      }

      // The host comes last: its dialog is the one step that is not the form's
      // own, and the agent it is for must be complete before it opens.
      const landedDevice: CreateAgentDevice | 'device' = boundDevice
        ? 'device'
        : device === 'cloudHost' && createdDevice !== 'cloudHost'
          ? await provisionCloudHost(agentId)
          : device;

      await refreshAgentList();
      onCreated(agentId, { device: landedDevice });
    } catch {
      setError(t('settingAgent.identity.createFailed'));
    } finally {
      setSaving(false);
    }
  };

  return {
    alreadyCreated: !!createdAgentId,
    avatar,
    cloudHost,
    description,
    device,
    error,
    initialAvatar,
    name,
    // Only explicit choices override a runtime's brand and workspace-aware name.
    runtimeIdentity: {
      avatar: avatar === initialAvatar ? undefined : avatar,
      name: chosenName,
      title,
    },
    saving,
    setAvatar,
    setDescription,
    setDevice,
    setName,
    setSlug: (value: string) => {
      setSlug(value);
      setError(undefined);
    },
    setTitle,
    slug,
    slugLocked: false,
    submit,
    title,
    uploadAvatar,
    uploading,
  };
};

/**
 * Coordinates switching between the native create form and the embedded
 * third-party runtime picker, locking mode switches while runtime creation is
 * in flight so pending writes cannot be abandoned mid-request.
 */
export const useCreateRuntimeMode = (onModeChange?: (mode: 'create' | 'runtime') => void) => {
  const [pickingRuntime, setPickingRuntime] = useState(false);
  const [runtimeCreating, setRuntimeCreating] = useState(false);

  const setRuntimeMode = (next: boolean) => {
    if (runtimeCreating) return;
    setPickingRuntime(next);
    onModeChange?.(next ? 'runtime' : 'create');
  };

  return {
    pickingRuntime,
    runtimeCreating,
    setRuntimeCreating,
    setRuntimeMode,
  };
};
