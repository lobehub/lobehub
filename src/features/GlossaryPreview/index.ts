export { default as GlossaryLinkElement } from './element';
export { default as GlossaryTermChip, type GlossaryTermElementProps } from './GlossaryTermChip';
export { remarkGlossaryLink } from './remarkGlossaryLink';
export {
  extractGlossaryTerms,
  GLOSSARY_LINK_TAG,
  type GlossaryLinkToken,
  splitGlossaryTerms,
} from './token';
export { invalidateGlossaryResolveCache, useGlossaryResolve } from './useGlossaryResolve';
