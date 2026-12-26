'use client';

import isEqual from 'fast-deep-equal';
import { memo } from 'react';

import { ActionMention } from '@/features/ChatInput/InputEditor/ActionTag/ActionMention';

import { type MarkdownElementProps } from '../type';

interface CredentialNodeProps {
  key?: string;
  name?: string;
}

/**
 * A `<credential key="…" name="…" />` tag in a user message rendered from its markdown (no
 * editor state): the same chip the composer shows, naming the credential, never its value.
 */
const Render = memo<MarkdownElementProps<CredentialNodeProps>>(({ node }) => {
  const { key, name } = node?.properties || {};
  const label = name || key;
  if (!label) return null;
  return <ActionMention category="credential" description={key} label={label} />;
}, isEqual);

Render.displayName = 'CredentialRender';

export default Render;
