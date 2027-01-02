import type { FC } from 'react';

import GlossaryTermChip, { type GlossaryTermElementProps } from './GlossaryTermChip';
import { remarkGlossaryLink } from './remarkGlossaryLink';
import { GLOSSARY_LINK_TAG } from './token';

/**
 * Host-agnostic glossary wikilink element: turns `[[term]]` into inline chips
 * with hover (desktop) / tap (mobile) definition cards.
 */
export const GlossaryLinkElement = {
  Component: GlossaryTermChip as FC<GlossaryTermElementProps>,
  remarkPlugin: remarkGlossaryLink,
  scope: 'all' as const,
  tag: GLOSSARY_LINK_TAG,
};

export default GlossaryLinkElement;
