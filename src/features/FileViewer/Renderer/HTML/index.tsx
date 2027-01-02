'use client';

import { isDesktop } from '@lobechat/const';
import { Flexbox, Highlighter, ToggleGroup } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CodeIcon, ExternalLinkIcon, EyeIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { InlineHtmlPreview, openSandboxedHtmlInBrowser } from '@/components/HtmlPreview';
import { ToolbarActionButton, toolbarToggleClassNames } from '@/components/PreviewToolbarAction';
import WebPageSketch from '@/components/Skeleton/Sketch/WebPage';

import { useTextFileLoader } from '../../hooks/useTextFileLoader';
import NotSupport from '../../NotSupport';

const styles = stylex.create({
  page: { width: '100%', height: '100%', padding: '0', minHeight: 0, overflow: 'hidden' },
  toolbar: {
    containerType: 'inline-size',
    flexShrink: 0,
    height: '40px',
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  body: { flex: '1', minHeight: 0, overflow: 'hidden' },
  bodySource: { overflow: 'auto' },
});

export interface HtmlPublishRenderProps {
  children: (slots: { liveBar?: ReactNode; trigger?: ReactNode }) => ReactNode;
  content: string;
}

type HtmlViewMode = 'render' | 'source';

interface HTMLViewerProps {
  fileId: string;
  fileName?: string;
  renderHtmlPublish?: (props: HtmlPublishRenderProps) => ReactNode;
  url: string | null;
}

const HTMLViewer = memo<HTMLViewerProps>(({ fileName, renderHtmlPublish, url }) => {
  const { error, fileData, loading, tooLarge } = useTextFileLoader(url);
  const { t } = useTranslation('chat');
  const [mode, setMode] = useState<HtmlViewMode>('render');

  const handleOpenExternal = useCallback(() => {
    if (fileData === null) return;
    openSandboxedHtmlInBrowser({ html: fileData, title: fileName });
  }, [fileData, fileName]);

  if (!loading && fileData === null)
    return (
      <Flexbox>
        {error && <AsyncError error={error} variant={'block'} />}
        <NotSupport tooLarge={tooLarge} url={url} />
      </Flexbox>
    );

  if (loading || fileData === null) {
    return (
      <Flexbox className={stylex.props(styles.page).className}>
        <WebPageSketch />
      </Flexbox>
    );
  }

  const renderShell = (liveBar?: ReactNode, trigger?: ReactNode) => (
    <Flexbox className={stylex.props(styles.page).className}>
      {liveBar}
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.toolbar).className}
        gap={8}
        justify={'space-between'}
      >
        <ToggleGroup
          classNames={toolbarToggleClassNames}
          value={mode}
          variant={'outlined'}
          options={[
            {
              icon: <EyeIcon size="1em" />,
              label: t('workingPanel.localFile.preview.render'),
              value: 'render',
            },
            {
              icon: <CodeIcon size="1em" />,
              label: t('workingPanel.localFile.preview.source'),
              value: 'source',
            },
          ]}
          onChange={(value) => setMode(value as HtmlViewMode)}
        />
        <Flexbox horizontal align={'center'} gap={4}>
          {!isDesktop && (
            <ToolbarActionButton
              icon={ExternalLinkIcon}
              title={t('workingPanel.localFile.preview.openExternal')}
              onClick={handleOpenExternal}
            />
          )}
          {trigger}
        </Flexbox>
      </Flexbox>
      <div className={stylex.props(styles.body, mode === 'source' && styles.bodySource).className}>
        {mode === 'source' ? (
          <Highlighter language={'html'}>{fileData}</Highlighter>
        ) : (
          <InlineHtmlPreview content={fileData} />
        )}
      </div>
    </Flexbox>
  );

  if (renderHtmlPublish) {
    return renderHtmlPublish({
      children: ({ liveBar, trigger }) => renderShell(liveBar, trigger),
      content: fileData,
    });
  }

  return renderShell(undefined, undefined);
});

HTMLViewer.displayName = 'HTMLViewer';

export default HTMLViewer;
