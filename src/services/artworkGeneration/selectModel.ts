import type { EnabledProviderWithModels } from '@/types/aiProvider';

/**
 * Nano Banana 2 Lite leads: it accepts multiple style-reference images
 * (gpt-image-2 caps `imageUrls` at one) and is the cheapest per image, which
 * is what the one-click brand-style avatar path relies on.
 */
const PREFERRED_ARTWORK_MODELS = ['gemini-3.1-flash-lite-image', 'gpt-image-2'];

/**
 * A sheet is one busy landscape image of the same character drawn many times over, where keeping
 * the face identical matters more than price or several references.
 */
const PREFERRED_SHEET_MODELS = [
  'gpt-image-2.5-flare',
  'gpt-image-2',
  'gemini-3.1-flash-lite-image',
];

// Image variants of chat models carry an `:image` suffix (e.g.
// `gemini-3.1-flash-lite-image:image`), standalone image models do not.
const baseModelId = (id: string) => id.split(':')[0];

export const selectAgentArtworkModel = (
  providers: EnabledProviderWithModels[],
  { sheet = false }: { sheet?: boolean } = {},
) => {
  for (const preferred of sheet ? PREFERRED_SHEET_MODELS : PREFERRED_ARTWORK_MODELS) {
    for (const provider of providers) {
      const model = provider.children.find(({ id }) => baseModelId(id) === preferred);
      if (model) return { model, provider };
    }
  }

  const provider = providers[0];
  const model = provider?.children[0];

  return provider && model ? { model, provider } : undefined;
};
