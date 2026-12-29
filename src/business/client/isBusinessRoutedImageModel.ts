/**
 * Whether a `(provider, model)` pair names a server-routed virtual image model that the
 * backend resolves dynamically rather than matching a concrete enabled model card upfront.
 */
export const isBusinessRoutedImageModel = (_params: {
  model?: string;
  provider?: string;
}): boolean => false;
