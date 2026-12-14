import { Button, Center, Flexbox, FluentEmoji } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type ComponentType, type CSSProperties } from 'react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { MORE_FILE_PREVIEW_REQUEST_URL } from '@/const/url';
import { downloadFile } from '@/utils/client/downloadFile';

const styles = stylex.create({
  page: {
    width: '100%',
    margin: '12px',
    padding: '24px',
    borderRadius: '4px',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
  },
});

interface NotSupportProps {
  fileName?: string;
  style?: CSSProperties;
  /** Explain a bounded-preview limit instead of claiming the format is unsupported. */
  tooLarge?: boolean;
  url?: string | null;
}

const NotSupport: ComponentType<NotSupportProps> = ({ fileName, url, style, tooLarge }) => {
  const { t } = useTranslation('file');
  const [loading, setLoading] = useState(false);

  return (
    <Flexbox
      className={stylex.props(styles.page).className}
      id="not-support-renderer"
      style={style}
    >
      <Center height={'100%'}>
        <Flexbox align={'center'} gap={12}>
          <FluentEmoji emoji={'👀'} size={ICON_DISPLAY_SIZE.xl} />
          <Flexbox style={{ textAlign: 'center' }}>
            {tooLarge ? (
              t('preview.tooLarge')
            ) : (
              <Trans
                i18nKey="preview.unsupportedFileAndContact"
                ns={'file'}
                components={[
                  <span key="0" />,
                  <a
                    aria-label={'todo'}
                    href={MORE_FILE_PREVIEW_REQUEST_URL}
                    key="1"
                    rel="noreferrer"
                    target="_blank"
                  />,
                ]}
              />
            )}
          </Flexbox>
          {url && (
            <Button
              loading={loading}
              onClick={async () => {
                setLoading(true);
                await downloadFile(url, fileName || 'download');
                setLoading(false);
              }}
            >
              {t('preview.downloadFile')}
            </Button>
          )}
        </Flexbox>
      </Center>
    </Flexbox>
  );
};

export default NotSupport;
