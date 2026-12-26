import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

const DEFAULT_BASE_URL = 'https://api.atlara.ai/v1';

/** One row of Atlara's public model catalogue (`GET /v1/model-catalogue`, no key needed). */
export interface AtlaraCatalogueEntry {
  capabilities?: string[];
  context_window?: number;
  deprecated?: boolean;
  model_id: string;
  price_in_hosted?: number;
  price_out_hosted?: number;
}

const fetchCatalogue = async (baseURL: string): Promise<Map<string, AtlaraCatalogueEntry>> => {
  const catalogue = new Map<string, AtlaraCatalogueEntry>();
  try {
    const res = await fetch(`${baseURL}/model-catalogue`, {
      headers: { Accept: 'application/json' },
      method: 'GET',
    });
    if (!res.ok) return catalogue;
    const body = (await res.json()) as { data?: AtlaraCatalogueEntry[] };
    for (const entry of body?.data ?? []) {
      if (entry?.model_id) catalogue.set(entry.model_id, entry);
    }
  } catch {
    // The catalogue only enriches the account's model list; without it the ids are kept as is.
  }
  return catalogue;
};

export const params = {
  baseURL: DEFAULT_BASE_URL,
  debug: {
    chatCompletion: () => process.env.DEBUG_ATLARA_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const ids: string[] = (modelsPage?.data ?? [])
      .map((model: { id?: string }) => model?.id)
      .filter((id: string | undefined): id is string => !!id);

    const baseURL = ((client as any).baseURL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    const catalogue = await fetchCatalogue(baseURL);

    const standardList = ids.flatMap((id) => {
      const entry = catalogue.get(id);
      if (!entry) return [{ id }];

      const capabilities = entry.capabilities ?? [];
      // GET /v1/models lists every model enabled for the workspace, including image,
      // audio and embedding models. Keep the chat models only.
      if (!capabilities.includes('chat') || entry.deprecated) return [];

      return [
        {
          contextWindowTokens: entry.context_window || undefined,
          functionCall: capabilities.includes('tool_use'),
          id,
          pricing:
            entry.price_in_hosted !== undefined && entry.price_out_hosted !== undefined
              ? { input: entry.price_in_hosted, output: entry.price_out_hosted }
              : undefined,
          reasoning: capabilities.includes('reasoning'),
          vision: capabilities.includes('vision'),
        },
      ];
    });

    return processMultiProviderModelList(standardList, 'atlara');
  },
  provider: ModelProvider.Atlara,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeAtlaraAI = createOpenAICompatibleRuntime(params);
