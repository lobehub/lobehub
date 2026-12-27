import type { AgentArtworkComposition, AgentArtworkPromptInput } from '@lobechat/prompts';

interface GenerateCharacterArtworkInput extends AgentArtworkPromptInput {
  finalize?: (url: string) => Promise<string>;
  persist?: boolean;
}

interface GenerateCharacterSetOptions {
  composition?: AgentArtworkComposition;
  currentAvatarUrl?: string | null;
  /** Post-processes the generated avatar (the transparent cut-out) before it is saved. */
  finalizeAvatar?: (url: string) => Promise<string>;
  generate: (input: GenerateCharacterArtworkInput) => Promise<string | undefined>;
  input: AgentArtworkPromptInput;
}

export const generateCharacterSet = async ({
  composition,
  currentAvatarUrl,
  finalizeAvatar,
  generate,
  input,
}: GenerateCharacterSetOptions) => {
  let avatarUrl = currentAvatarUrl || undefined;

  if (!composition || composition === 'avatar') {
    // The store saves the finalized (cut-out) avatar but resolves with the opaque
    // original, which is the better character reference for the full body below.
    const generatedAvatarUrl = await generate({
      ...input,
      composition: 'avatar',
      finalize: finalizeAvatar,
    });
    if (generatedAvatarUrl) avatarUrl = generatedAvatarUrl;
  }

  if (!composition || composition === 'fullBody') {
    const fullBodyUrl = await generate({
      ...input,
      composition: 'fullBody',
      persist: false,
      referenceImageUrl: avatarUrl,
      styleReferenceImageUrls: avatarUrl ? undefined : input.styleReferenceImageUrls,
    });

    return { avatarUrl, fullBodyUrl };
  }

  return { avatarUrl, fullBodyUrl: undefined };
};
