import { TITLE_BAR_HEIGHT } from '@lobechat/desktop-bridge';
import { extractHtmlTitle } from '@lobechat/html-artifact';
import { exportFile } from '@lobechat/utils/client';
import { Block, Button, Drawer, Flexbox, Highlighter, HtmlPreview, Tabs } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Code2, Download, Eye } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isDesktop } from '@/const/version';

const styles = stylex.create({ container: { height: '100%' } });

const hideHtmlPreviewActions = () => null;

interface HtmlPreviewDrawerProps {
  content: string;
  onClose: () => void;
  open: boolean;
}

const HtmlPreviewDrawer = memo<HtmlPreviewDrawerProps>(({ content, open, onClose }) => {
  const { t } = useTranslation('components');
  const [mode, setMode] = useState<'preview' | 'code'>('preview');

  const sanitizeFileName = useCallback((name: string) => {
    return name
      .replaceAll(/["*/:<>?\\|]/g, '-')
      .replaceAll(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
  }, []);

  const onDownload = useCallback(() => {
    const title = extractHtmlTitle(content);
    const base = title ? sanitizeFileName(title) : `chat-html-preview-${Date.now()}`;
    exportFile(content, `${base}.html`);
  }, [content, sanitizeFileName]);

  const extra = (
    <Flexbox horizontal align={'center'} gap={8}>
      <Tabs
        activeKey={mode}
        items={[
          {
            key: 'preview',
            label: (
              <Flexbox horizontal align={'center'} gap={6}>
                <Eye size="1em" />
                {t('HtmlPreview.mode.preview')}
              </Flexbox>
            ),
          },
          {
            key: 'code',
            label: (
              <Flexbox horizontal align={'center'} gap={6}>
                <Code2 size="1em" />
                {t('HtmlPreview.mode.code')}
              </Flexbox>
            ),
          },
        ]}
        onChange={(key) => setMode(key as 'preview' | 'code')}
      />
      <Button icon={<Download size="1em" />} variant={'secondary'} onClick={onDownload}>
        {t('HtmlPreview.actions.download')}
      </Button>
    </Flexbox>
  );

  return (
    <Drawer
      containerMaxWidth={'100%'}
      extra={extra}
      height={isDesktop ? `calc(100vh - ${TITLE_BAR_HEIGHT}px)` : '100vh'}
      open={open}
      placement="bottom"
      title={t('HtmlPreview.title')}
      styles={{
        bodyContent: { height: '100%', padding: 0 },
        header: { paddingBlock: 8, paddingInline: 12 },
      }}
      onClose={onClose}
    >
      {mode === 'preview' ? (
        <Block className={stylex.props(styles.container).className}>
          <HtmlPreview
            actionsRender={hideHtmlPreviewActions}
            copyable={false}
            downloadable={false}
            style={{ height: '100%' }}
            styles={{ iframe: { height: '100%' } }}
            title={t('HtmlPreview.iframeTitle')}
            variant={'borderless'}
          >
            {content}
          </HtmlPreview>
        </Block>
      ) : (
        <Block className={stylex.props(styles.container).className}>
          <Highlighter
            language={'html'}
            showLanguage={false}
            style={{ height: '100%', overflow: 'auto' }}
          >
            {content}
          </Highlighter>
        </Block>
      )}
    </Drawer>
  );
});

HtmlPreviewDrawer.displayName = 'HtmlPreviewDrawer';

/**  Superseded by Canvas (`lobe-canvas`); kept so existing conversations keep rendering. */
export default HtmlPreviewDrawer;
