import { isRecord } from '@lobechat/utils/object';
import type { LobeDefaultAiModelListItem, ModelAbilities } from 'model-bank';

/**
 * One card from `<PROVIDER>_MODEL_LIST` (`serverModelLists`). That list is what
 * the settings card renders; it is not part of the static model bank.
 */
interface ServerModelMediaCard {
  abilities?: ModelAbilities;
  id: string;
  providerId?: string;
}

interface ResolveModelMediaCapabilitiesParams {
  builtinModels: LobeDefaultAiModelListItem[];
  model: string;
  provider: string;
  /** Parsed `<PROVIDER>_MODEL_LIST`, when the caller has it. */
  serverModels?: readonly ServerModelMediaCard[];
  /** The database stores abilities as an untyped JSON column. */
  userAbilities?: unknown;
}

/**
 * Match the client's enabled-model merge: a nonempty user abilities object
 * replaces the bundled abilities, including explicit false values. Otherwise
 * an env model list wins over the static bank, so a vision tag that the
 * settings card already shows is the same flag the run uses. Media routing
 * and context assembly must agree or native attachments are discarded.
 */
export const resolveModelMediaCapabilities = ({
  builtinModels,
  model,
  provider,
  serverModels,
  userAbilities,
}: ResolveModelMediaCapabilitiesParams):
  Pick<ModelAbilities, 'audio' | 'video' | 'vision'> | undefined => {
  if (isRecord(userAbilities) && Object.keys(userAbilities).length > 0) {
    return {
      audio: userAbilities.audio === true,
      video: userAbilities.video === true,
      vision: userAbilities.vision === true,
    };
  }

  const declared = serverModels?.find(
    (item) => item.id === model && (item.providerId === undefined || item.providerId === provider),
  );
  if (declared?.abilities) return declared.abilities;

  // Preserve the canonical-model fallback used by aggregation providers.
  return (
    builtinModels.find((item) => item.id === model && item.providerId === provider) ??
    builtinModels.find((item) => item.id === model)
  )?.abilities;
};
