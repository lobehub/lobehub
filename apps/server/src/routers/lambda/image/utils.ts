import { getModelParameters, getModelPricing } from '@lobechat/model-runtime';
import { isPlainRecord } from '@lobechat/utils/object';
import { IMAGE_TASK_LAYERS } from 'model-bank/imageParameters';

/**
 * Fill model-card parameter defaults into `generationParams` for parameters
 * required by lookup-based image pricing.
 *
 * Lookup pricing (e.g. `grok-imagine-image-2.0` priced by
 * `pricingParams: ['quality', 'resolution']`) requires every lookup param to
 * be present, otherwise `computeImageCost` returns `undefined` and the whole
 * request is rejected with `Unable to compute cost for model`. Client callers
 * may omit optional parameters, so before charging we backfill each missing
 * lookup param from the model card's parameter defaults — the same values the
 * upstream provider would apply anyway (xAI defaults to `medium`/`1k`).
 *
 * Non-lookup pricing and fully-absent model cards return the params untouched.
 *
 * Generic over the params object so required fields (e.g. `prompt`) survive
 * the round trip for callers; `null` lookup values are treated as missing,
 * matching `computeImageCost` which rejects both `null` and `undefined`.
 */
export const applyLookupPricingParamDefaults = async <T extends Record<string, unknown>>(
  generationParams: T,
  model: string,
  provider: string,
): Promise<T> => {
  let pricingParams: string[] | undefined;

  try {
    const pricing = await getModelPricing(model, provider);
    const lookupUnit = pricing?.units.find(
      (unit) => unit.name === 'imageGeneration' && unit.strategy === 'lookup',
    );
    pricingParams =
      lookupUnit && lookupUnit.strategy === 'lookup' ? lookupUnit.lookup?.pricingParams : undefined;
  } catch {
    // Pricing resolution is best-effort here: CostService will report a
    // precise error afterwards if the pricing really is unusable.
    return generationParams;
  }

  if (!pricingParams || pricingParams.length === 0) return generationParams;

  const missingParams = pricingParams.filter(
    (param) => generationParams[param] === undefined || generationParams[param] === null,
  );
  if (missingParams.length === 0) return generationParams;

  const parameters = (await getModelParameters(model, provider)) as
    Record<string, { default?: unknown } | undefined> | undefined;
  if (!parameters) return generationParams;

  const updates: Record<string, unknown> = {};
  for (const param of missingParams) {
    const fallback = parameters[param]?.default;
    if (fallback !== undefined && fallback !== null) {
      updates[param] = fallback;
    }
  }

  return Object.keys(updates).length > 0 ? { ...generationParams, ...updates } : generationParams;
};

/**
 * Recursively validate that no full URLs are present in the config
 * This is a defensive check to ensure only keys are stored in database
 */
export function validateNoUrlsInConfig(obj: any, path: string = ''): void {
  if (typeof obj === 'string') {
    if (obj.startsWith('http://') || obj.startsWith('https://')) {
      throw new Error(
        `Invalid configuration: Found full URL instead of key at ${path || 'root'}. ` +
          `URL: "${obj.slice(0, 100)}${obj.length > 100 ? '...' : ''}". ` +
          `All URLs must be converted to storage keys before database insertion.`,
      );
    }
  } else if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      validateNoUrlsInConfig(item, `${path}[${index}]`);
    });
  } else if (obj && typeof obj === 'object') {
    Object.entries(obj).forEach(([key, value]) => {
      const currentPath = path ? `${path}.${key}` : key;
      validateNoUrlsInConfig(value, currentPath);
    });
  }
}

/**
 * Core semantic parameters (reference images and specialized task directives) that must never be
 * silently stripped when a request is dynamically routed to a target model. If the routed model's
 * schema still does not support one of these after reference normalization, the request must fail
 * loudly with BAD_REQUEST rather than generating an unrelated image.
 */
export const NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS = new Set([
  'imageTask',
  'imageUrl',
  'imageUrls',
  'layerCount',
]);

const extractTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractPositiveFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

export interface ExtractedImageSizingParams {
  aspectRatio?: string;
  height?: number;
  resolution?: string;
  size?: string;
  width?: number;
}

/**
 * Extracts runtime-validated sizing fields from caller image params without encoding
 * provider-specific routing policy.
 */
export const extractImageSizingParams = (
  params: Record<string, unknown>,
): ExtractedImageSizingParams | undefined => {
  const aspectRatio = extractTrimmedString(params.aspectRatio);
  const height = extractPositiveFiniteNumber(params.height);
  const resolution = extractTrimmedString(params.resolution);
  const size = extractTrimmedString(params.size);
  const width = extractPositiveFiniteNumber(params.width);

  if (!aspectRatio && !height && !resolution && !size && !width) return undefined;

  return {
    ...(aspectRatio !== undefined && { aspectRatio }),
    ...(height !== undefined && { height }),
    ...(resolution !== undefined && { resolution }),
    ...(size !== undefined && { size }),
    ...(width !== undefined && { width }),
  };
};

/**
 * Distinct non-empty reference image URLs across `imageUrl` and `imageUrls`, counted the way
 * `normalizeDynamicImageReferenceParams` merges them for a routed model.
 */
export const countReferenceImages = (params: Record<string, unknown>): number => {
  const urls = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) urls.add(value.trim());
  };
  add(params.imageUrl);
  if (Array.isArray(params.imageUrls)) params.imageUrls.forEach(add);
  return urls.size;
};

/**
 * Losslessly adapts single-image vs multi-image reference fields to match the routed model's
 * declared parameter schema (`imageUrl` <-> `imageUrls`) before unsupported-param validation.
 *
 * Multi-image inputs (`imageUrls.length > 1`) targeting a single-image-only schema are left
 * untouched so validation rejects them instead of dropping extra reference images.
 */
export const normalizeDynamicImageReferenceParams = <T extends Record<string, unknown>>(
  params: T,
  parametersSchema: Record<string, unknown>,
): T => {
  const supportsImageUrl = 'imageUrl' in parametersSchema;
  const supportsImageUrls = 'imageUrls' in parametersSchema;

  if (supportsImageUrls && !supportsImageUrl && 'imageUrl' in params) {
    const { imageUrl, ...rest } = params;
    const trimmed = typeof imageUrl === 'string' ? imageUrl.trim() : '';
    if (!trimmed) return rest as unknown as T;

    const existing = Array.isArray(rest.imageUrls)
      ? rest.imageUrls
          .filter((url): url is string => typeof url === 'string' && url.trim().length > 0)
          .map((url) => url.trim())
      : [];
    const merged = existing.includes(trimmed) ? existing : [trimmed, ...existing];
    return { ...rest, imageUrls: merged } as unknown as T;
  }

  if (supportsImageUrl && !supportsImageUrls && 'imageUrls' in params) {
    const { imageUrls, ...rest } = params;
    if (!Array.isArray(imageUrls)) return params;

    const normalized = imageUrls
      .filter((url): url is string => typeof url === 'string' && url.trim().length > 0)
      .map((url) => url.trim());
    if (normalized.length === 0) return rest as unknown as T;

    const existingUrl = typeof rest.imageUrl === 'string' ? rest.imageUrl.trim() : '';
    if (normalized.length === 1 && (!existingUrl || existingUrl === normalized[0])) {
      return { ...rest, imageUrl: normalized[0] } as unknown as T;
    }
  }

  return params;
};

/**
 * Keys of `params` that the model's declared parameter schema does not accept.
 *
 * Upstream image APIs reject unknown fields outright (gpt-image returns `400 Unknown parameter:
 * 'height'`), and that rejection only surfaces after the task is queued and charged, as an opaque
 * async failure. Callers that build params by hand (CLI, agent tools, API) therefore need the same
 * contract the image page enforces client-side. `prompt` is always accepted; `undefined`/`null`
 * values carry nothing to the provider and are ignored.
 */
export const findUnsupportedImageParams = (
  params: Record<string, unknown>,
  parametersSchema: Record<string, unknown>,
): string[] =>
  Object.entries(params)
    .filter(
      ([key, value]) =>
        key !== 'prompt' && value !== undefined && value !== null && !(key in parametersSchema),
    )
    .map(([key]) => key);

const ASPECT_RATIO_RE = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/;

const parseAspectRatio = (value: string): number | undefined => {
  const match = ASPECT_RATIO_RE.exec(value.trim());
  if (!match) return undefined;

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    return undefined;

  return width / height;
};

const findClosestAspectRatio = (requested: string, candidates: unknown[]): string | undefined => {
  const targetRatio = parseAspectRatio(requested);
  if (targetRatio === undefined) return undefined;

  let best: string | undefined;
  let bestDistance = Infinity;

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const ratio = parseAspectRatio(candidate);
    if (ratio === undefined) continue;

    // Log-ratio distance is symmetric across portrait and landscape orientations.
    const distance = Math.abs(Math.log(targetRatio / ratio));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }

  return best;
};

export type DynamicImageParamAdjustmentAction = 'normalized' | 'snapped' | 'stripped';

export interface DynamicImageParamAdjustment {
  action: DynamicImageParamAdjustmentAction;
  param: string;
}

/**
 * Sanitizes optional parameter values on dynamically routed requests against the resolved target
 * model's declared schema so cross-model defaults or freeform caller hints (e.g.
 * `resolution: '768P'`, `aspectRatio: '1200:630'`) never fail upstream.
 *
 * - Semantic directives (`NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS`) and `prompt` are left untouched
 *   so downstream validators fail loudly on invalid task/reference inputs.
 * - Enum fields keep exact matches, normalize case-insensitive string matches, snap numeric
 *   `aspectRatio` strings (`W:H`) to the closest declared ratio, and strip anything else.
 * - Numeric range fields (`min` / `max`) strip non-finite or out-of-range values; if either
 *   `width` or `height` is stripped, its paired dimension is stripped too so the model does not
 *   receive a distorted half-dimension.
 * - Boolean fields (declared with a boolean default and no `enum`) strip non-boolean values.
 */
export const sanitizeDynamicImageParamValues = <T extends Record<string, unknown>>(
  params: T,
  parametersSchema: Record<string, unknown>,
  adjustments?: DynamicImageParamAdjustment[],
): T => {
  const next: Record<string, unknown> = {};
  let widthOrHeightStripped = false;

  for (const [key, value] of Object.entries(params)) {
    if (
      key === 'prompt' ||
      value === undefined ||
      value === null ||
      NON_STRIPPABLE_DYNAMIC_IMAGE_PARAMS.has(key)
    ) {
      next[key] = value;
      continue;
    }

    const fieldSchema = parametersSchema[key];
    if (!isPlainRecord(fieldSchema)) {
      next[key] = value;
      continue;
    }

    if (Array.isArray(fieldSchema.enum)) {
      if (fieldSchema.enum.includes(value)) {
        next[key] = value;
        continue;
      }

      if (typeof value === 'string') {
        const lower = value.toLowerCase();
        const caseMatch = fieldSchema.enum.find(
          (entry): entry is string => typeof entry === 'string' && entry.toLowerCase() === lower,
        );
        if (caseMatch !== undefined) {
          next[key] = caseMatch;
          adjustments?.push({ action: 'normalized', param: key });
          continue;
        }

        if (key === 'aspectRatio') {
          const closest = findClosestAspectRatio(value, fieldSchema.enum);
          if (closest !== undefined) {
            next[key] = closest;
            adjustments?.push({ action: 'snapped', param: key });
            continue;
          }
        }
      }

      // Unsupported enum value on a dynamically routed model: strip so the target model's
      // default applies instead of failing upstream.
      adjustments?.push({ action: 'stripped', param: key });
      continue;
    }

    const hasNumericBounds =
      typeof fieldSchema.min === 'number' || typeof fieldSchema.max === 'number';
    if (hasNumericBounds) {
      const validNumber =
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (typeof fieldSchema.min !== 'number' || value >= fieldSchema.min) &&
        (typeof fieldSchema.max !== 'number' || value <= fieldSchema.max);
      if (validNumber) {
        next[key] = value;
      } else {
        adjustments?.push({ action: 'stripped', param: key });
        if (key === 'width' || key === 'height') {
          widthOrHeightStripped = true;
        }
      }
      continue;
    }

    if (typeof fieldSchema.default === 'boolean') {
      if (typeof value === 'boolean') {
        next[key] = value;
      } else {
        adjustments?.push({ action: 'stripped', param: key });
      }
      continue;
    }

    next[key] = value;
  }

  if (widthOrHeightStripped) {
    if ('width' in next) {
      delete next.width;
      adjustments?.push({ action: 'stripped', param: 'width' });
    }
    if ('height' in next) {
      delete next.height;
      adjustments?.push({ action: 'stripped', param: 'height' });
    }
  }

  return next as T;
};

/**
 * Why an `imageTask` request cannot run, or `undefined` when it can.
 *
 * The image page enforces these rules, but CLI, OpenAPI and agent-tool callers build params by
 * hand, and a layer decomposition is slow and billed per returned layer, so reject it before
 * anything is queued or charged:
 * - the value must be one the model declares;
 * - `layers` decomposes an existing image, so it needs a reference image;
 * - `layers` returns up to 7 images per request, so one request per batch.
 */
export const findImageTaskViolation = (
  params: Record<string, unknown>,
  imageNum: number,
  parametersSchema: Record<string, unknown>,
): string | undefined => {
  const imageTask = params.imageTask;
  if (imageTask === undefined || imageTask === null) return;

  const declared = (parametersSchema.imageTask as { enum?: unknown[] } | undefined)?.enum;
  if (Array.isArray(declared) && !declared.includes(imageTask)) {
    return `Unsupported imageTask: ${String(imageTask)}. Supported: ${declared.join(', ')}`;
  }

  if (imageTask !== IMAGE_TASK_LAYERS) return;

  const imageUrls = params.imageUrls;
  const hasReference =
    (typeof params.imageUrl === 'string' && params.imageUrl.length > 0) ||
    (Array.isArray(imageUrls) && imageUrls.length > 0);
  if (!hasReference) return 'imageTask "layers" requires a reference image (imageUrls).';
  if (imageNum !== 1)
    return 'imageTask "layers" supports only one image per request (imageNum: 1).';

  // The requested count sizes the budget hold, so an out-of-range one must not reach the model
  const layerCount = params.layerCount;
  if (layerCount === undefined || layerCount === null) return;
  const range = parametersSchema.layerCount as { max?: number; min?: number } | undefined;
  if (
    !range ||
    typeof layerCount !== 'number' ||
    !Number.isInteger(layerCount) ||
    (range.min !== undefined && layerCount < range.min) ||
    (range.max !== undefined && layerCount > range.max)
  ) {
    return range
      ? `layerCount must be an integer from ${range.min} to ${range.max}, or null to let the model decide.`
      : 'This model does not support layerCount.';
  }
};

/**
 * A lookup-priced parameter whose value has no entry in the model's price table.
 */
export interface UnsupportedLookupPricingParam {
  /** Parameter name, or the joined names (`quality + resolution`) when only the combination is unpriced. */
  param: string;
  /** Values the price table accepts for this parameter (or the priced combinations). */
  supported: string[];
  /** Value received from the caller, as a string (`a, b` for a combination). */
  value: string;
}

/**
 * Find a lookup-priced parameter whose value cannot be priced.
 *
 * `computeImageCost` joins the `pricingParams` values into a key and reads it from the lookup
 * `prices` table by exact (case-sensitive) match; a miss makes the precharge fail with an opaque
 * `Unable to compute cost for model`. Checking here lets callers get a precise, actionable error
 * before anything is queued or charged. Wrong input is rejected, never normalized (`"1k"` is not
 * rewritten to `"1K"`) and never replaced by the card default.
 *
 * The supported values come from the `prices` keys, not the card's parameter `enum`: the price
 * table is the thing that decides whether precharge succeeds, while the enum is only the UI list
 * and can drift from it (custom cards, case differences, a value added to one but not the other).
 * Parameters that are missing are left alone: `applyLookupPricingParamDefaults` backfills them
 * and `CostService` reports the ones it cannot.
 *
 * Returns `undefined` for non-lookup pricing, unresolvable pricing, or fully priced params.
 */
export const findUnsupportedLookupPricingParam = async (
  params: Record<string, unknown>,
  model: string,
  provider: string,
): Promise<UnsupportedLookupPricingParam | undefined> => {
  let pricingParams: string[] | undefined;
  let prices: Record<string, unknown> | undefined;

  try {
    const pricing = await getModelPricing(model, provider);
    const lookupUnit = pricing?.units.find(
      (unit) => unit.name === 'imageGeneration' && unit.strategy === 'lookup',
    );
    if (lookupUnit && lookupUnit.strategy === 'lookup') {
      pricingParams = lookupUnit.lookup?.pricingParams;
      prices = lookupUnit.lookup?.prices;
    }
  } catch {
    // Best-effort, same as `applyLookupPricingParamDefaults`.
    return undefined;
  }

  if (!pricingParams || pricingParams.length === 0 || !prices) return undefined;

  const values = pricingParams.map((name) => params[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;

  const stringValues = values.map(String);
  const priceKeys = Object.keys(prices);
  if (priceKeys.includes(stringValues.join('_'))) return undefined;

  // Keys are the param values joined by `_`; split them back per parameter when unambiguous.
  const splitKeys = priceKeys.map((key) => key.split('_'));
  const canSplit =
    pricingParams.length === 1 || splitKeys.every((parts) => parts.length === pricingParams.length);

  if (canSplit) {
    for (const [index, name] of pricingParams.entries()) {
      const supported = [
        ...new Set(pricingParams.length === 1 ? priceKeys : splitKeys.map((parts) => parts[index])),
      ];
      if (!supported.includes(stringValues[index])) {
        return { param: name, supported, value: stringValues[index] };
      }
    }
  }

  // Every value is individually priced but not together, or the keys cannot be split.
  return {
    param: pricingParams.join(' + '),
    supported: priceKeys,
    value: stringValues.join(', '),
  };
};
