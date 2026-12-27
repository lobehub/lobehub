import {
  AGENT_ARTWORK_STYLES,
  type AgentArtworkStyle,
  isAgentAvatarStyle,
} from '@lobechat/prompts';
import type { AgentProfile } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveAgentBackground } from '@/features/AgentProfileArtwork';
import { useStore } from '@/features/AgentSetting/store';
import { styleReferencesForArtworkStyle } from '@/features/ArtworkStudio';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { resolveArtworkReferenceSource } from '@/services/artworkGeneration';
import { useAgentStore } from '@/store/agent';
import {
  agentArtworkSelectors,
  agentByIdSelectors,
  agentSelectors,
  builtinAgentSelectors,
} from '@/store/agent/selectors';
import { useAiInfraStore } from '@/store/aiInfra';
import { aiProviderSelectors } from '@/store/aiInfra/selectors';
import { useFileStore } from '@/store/file';
import { globalHelpers } from '@/store/global/helpers';

/** A sheet is a large picture; the avatar limit of 1 MB would refuse most of them. */
const MAX_SHEET_SIZE = 10 * 1024 * 1024;

/** The stored id is free text, and a preset may be gone by now. */
const resolveStyle = (value?: string): AgentArtworkStyle =>
  isAgentAvatarStyle(value)
    ? value
    : (AGENT_ARTWORK_STYLES.find((style) => style === value) ?? 'anime');

export const useCharacterCard = () => {
  const { t } = useTranslation('setting');
  const appOrigin = useAppOrigin();
  const [agentId = '', disabled] = useStore((s) => [s.id, s.disabled]);
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
  const profile = useAgentStore(agentSelectors.getAgentProfileById(agentId));
  const storedAvatar = useAgentStore(agentSelectors.getAgentStoredAvatarById(agentId));
  const generation = useAgentStore(agentArtworkSelectors.generationByAgentId(agentId));
  const cancelGeneration = useAgentStore((s) => s.cancelAgentArtworkGeneration);
  const generateArtwork = useAgentStore((s) => s.generateAgentArtwork);
  const generateCard = useAgentStore((s) => s.generateAgentCharacterCard);
  const withOpening = !useAgentStore(builtinAgentSelectors.isInboxAgent);
  const withStyle = useAgentStore(agentByIdSelectors.isAgentSystemRoleAppliedById(agentId));
  const systemRole = useAgentStore(agentByIdSelectors.getAgentSystemRoleById(agentId));
  const updateMeta = useAgentStore((s) => s.updateAgentMetaById);
  const updateProfile = useAgentStore((s) => s.updateAgentProfileById);
  const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);
  const canGenerate = useAiInfraStore(
    (s) => aiProviderSelectors.enabledImageModelList(s).length > 0,
  );
  const [uploading, setUploading] = useState(false);

  const failed = generation?.kind === 'sheet' && generation.status === 'error';

  const style = resolveStyle(profile?.artworkStyle);

  const save = (patch: Partial<AgentProfile>) => updateProfile(agentId, patch);

  const generate = async () => {
    // The most complete picture of the character wins: whole figure, then avatar, then the image
    // the user once asked the artwork to follow.
    const referenceImageUrl = [
      profile?.fullBodyArtwork,
      storedAvatar,
      profile?.artworkReferenceImage,
    ]
      .map((source) => resolveArtworkReferenceSource(source, appOrigin).imageUrl)
      .find(Boolean);

    const styleReferenceImageUrls = styleReferencesForArtworkStyle(style, appOrigin);
    let sheet: string | undefined;
    try {
      sheet = await generateCard({
        id: agentId,
        locale: globalHelpers.getCurrentLanguage(),
        onVoiceFailed: () => toast.error(t('characterCard.voiceFailed')),
        referenceImageUrl,
        style,
        styleReferenceImageUrls,
        voice: {
          heading: t('settingAgent.speakingStyle.lines.styleHeading'),
          withOpening,
          withStyle,
        },
      });
    } catch {
      // Without a sheet the card itself shows the failure; an existing one stays in view.
      if (!profile?.characterSheet) return;
      toast.error(t('settingAgent.artwork.generateFailed'));
      await cancelGeneration(agentId);
    }

    // No sheet: it failed or was cancelled.
    if (!sheet) return;
    // Drawing the sheet takes a minute, and a cover may have been uploaded in the meantime.
    const current = agentSelectors.getAgentMetaById(agentId)(useAgentStore.getState());
    if (resolveAgentBackground(current.backgroundColor)) return;
    try {
      await generateArtwork({
        backgroundIdentity: resolveArtworkReferenceSource(current.backgroundColor, appOrigin).text,
        description: current.description,
        id: agentId,
        kind: 'background',
        name: current.name,
        // The cover belongs to the character that was just drawn.
        referenceImageUrl: referenceImageUrl ?? sheet,
        style,
        systemRole,
        title: current.title,
      });
    } catch {
      // The cover shows the failure itself, with a way to try again.
    }
  };

  const upload = async (file: File) => {
    if (file.size > MAX_SHEET_SIZE) {
      toast.error(t('characterCard.sizeExceeded'));
      return;
    }

    setUploading(true);
    try {
      const result = await uploadWithProgress({ file, ref: { kind: 'agent', type: 'avatar' } });
      if (!result?.url) throw new Error('Upload returned no URL');
      await save({ characterSheet: result.url });
      // A failed generation is settled by this picture; its message would hide it.
      if (failed) await cancelGeneration(agentId);
    } catch (error) {
      console.error('Failed to upload the character sheet:', error);
      toast.error(t('settingAgent.artwork.uploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  return {
    agentId,
    /** An avatar or a cover is being generated: only one runs per agent. */
    busy: generation?.status === 'generating',
    canGenerate,
    /** The cover shows its progress or its failure. */
    coverActive: generation?.kind === 'background',
    cancel: () => void cancelGeneration(agentId),
    failed,
    generate,
    generating: generation?.kind === 'sheet' && generation.status === 'generating',
    meta,
    profile,
    readOnly: !!disabled,
    save,
    saveMeta: updateMeta,
    storedAvatar,
    style,
    systemRole,
    upload,
    uploading,
    writing: !!generation?.writing,
  };
};
