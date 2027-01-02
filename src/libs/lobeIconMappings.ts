import { Codex, LobeBase, providerMappings } from '@lobehub/icons';
import type { ComponentProps } from 'react';
import { createElement } from 'react';

import { OrvadoIcon } from './orvadoIcon';

/**
 * Brands @lobehub/icons ships artwork for but does not map to a provider id yet
 * (checked against 6.21.0). `ProviderIcon` and `ProviderCombine` look ids up in
 * this shared table, so appending here covers every surface. Each entry names
 * the id it must resolve and is skipped once the package maps that id itself;
 * drop the entry after the installed release does.
 */
const LOCAL_PROVIDER_MAPPINGS = [
  { Icon: LobeBase, keywords: ['lobebase'], probe: 'lobebase' },
  { Icon: OrvadoIcon, keywords: ['orvado'], probe: 'orvado' },
];

type CodexCombineProps = ComponentProps<typeof Codex.Combine>;

/** The Codex mark next to the name ChatGPT: Codex's own wordmark would misname the provider. */
const ChatGPTCombine = (props: CodexCombineProps) =>
  createElement(Codex.Combine, {
    'aria-label': 'ChatGPT',
    'extra': 'ChatGPT',
    'extraStyle': { fontWeight: 600 },
    'showText': false,
    ...props,
  });

/**
 * Brands the package maps to a mark we do not want. It resolves `chatgpt` to the
 * OpenAI mark, so the subscription and the OpenAI API look the same wherever only
 * the icon shows, such as the provider rail of the model switch panel. The first
 * match wins, so these go in front of the package's own entries.
 */
const PROVIDER_MAPPING_OVERRIDES = [
  { Combine: ChatGPTCombine, Icon: Codex, keywords: ['chatgpt'] },
];

let registered = false;

export const registerLocalIconMappings = () => {
  if (registered) return;
  registered = true;

  providerMappings.unshift(...PROVIDER_MAPPING_OVERRIDES);

  for (const { probe, ...mapping } of LOCAL_PROVIDER_MAPPINGS) {
    const mapped = providerMappings.some((item) =>
      item.keywords.some((keyword) => keyword.toLowerCase() === probe),
    );
    if (!mapped) providerMappings.push(mapping);
  }
};
