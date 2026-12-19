import { type MarkdownProps } from '@lobehub/ui';
import { Markdown } from '@lobehub/ui';
import { type FC, memo, useMemo } from 'react';

import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import { EXTERNAL_MEDIA_TAG, ExternalMediaRender, useExternalMediaGuard } from './ExternalMedia';

const MarkdownMessage = memo<MarkdownProps>(
  ({ children, componentProps, components, rehypePlugins, ...rest }) => {
    const { highlighterTheme, mermaidTheme, fontSize } = useUserStore(
      userGeneralSettingsSelectors.config,
    );

    // Message text can come from a model, a tool or another sender: an image or video it points
    // at is fetched only from this deployment's own addresses until the reader loads it.
    const externalMediaGuard = useExternalMediaGuard();
    const guardedRehypePlugins = useMemo(
      () => [...(rehypePlugins ?? []), externalMediaGuard] as MarkdownProps['rehypePlugins'],
      [rehypePlugins, externalMediaGuard],
    );
    const guardedComponents = useMemo<MarkdownProps['components']>(
      () => ({
        ...(components as Record<string, FC>),
        [EXTERNAL_MEDIA_TAG]: ExternalMediaRender as FC,
      }),
      [components],
    );

    return (
      <Markdown
        components={guardedComponents}
        fontSize={fontSize}
        rehypePlugins={guardedRehypePlugins}
        variant={'chat'}
        componentProps={{
          ...componentProps,
          highlight: {
            fullFeatured: true,
            theme: highlighterTheme,
            ...componentProps?.highlight,
          },
          mermaid: { fullFeatured: false, theme: mermaidTheme, ...componentProps?.mermaid },
        }}
        {...rest}
      >
        {children}
      </Markdown>
    );
  },
);

export default MarkdownMessage;
