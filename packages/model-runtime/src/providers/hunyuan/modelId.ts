/**
 * Tencent's own ids of the Hy text models (`hy3`, `hy3-preview`, `hy4-flash`).
 * Vendor-prefixed ids (`tencent/hy3`) belong to aggregators such as OpenRouter,
 * which take the standard effort values and translate them on their side.
 */
const isHyModel = (model: string) => /^hy\d/i.test(model);

/**
 * The `reasoning_effort` a Chat Completions request carries. Hy models have no
 * `none` level: their "off" is spelled `no_think`. Keyed by the model id rather
 * than the provider, so a relay serving a Hy model works too, and Hunyuan's
 * other models (DeepSeek, GLM) keep their own values.
 * Tencent's Responses API takes `none` as is, so only Chat Completions converts.
 *
 * @see https://cloud.tencent.com/document/product/1823/131208
 */
export const toWireReasoningEffort = <T extends string>(
  model: string,
  effort: T,
): T | 'no_think' => (effort === 'none' && isHyModel(model) ? 'no_think' : effort);
