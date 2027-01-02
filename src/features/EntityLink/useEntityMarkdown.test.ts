import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { GlossaryLinkElement } from '@/features/GlossaryPreview';

import EntityLinkElement from './element';
import { useEntityMarkdown } from './useEntityMarkdown';

describe('useEntityMarkdown', () => {
  it('mounts entity link and glossary preview elements', () => {
    const { result } = renderHook(() => useEntityMarkdown());

    expect(Object.keys(result.current.components ?? {})).toEqual([
      EntityLinkElement.tag,
      GlossaryLinkElement.tag,
    ]);
    expect(result.current.rehypePlugins).toEqual([EntityLinkElement.rehypePlugin]);
    expect(result.current.remarkPlugins).toEqual([GlossaryLinkElement.remarkPlugin]);
  });
});
