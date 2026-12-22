import { type UIChatMessage } from '@lobechat/types';
import { Button, Center, createStaticStyles, Flexbox, Text, toast } from '@lobehub/ui';
import { DownloadIcon, RotateCwIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { densityVars } from '@/styles/densityVars';

import ExportLayout from '../components/ExportLayout';
import TextOptions from '../ShareText/TextOptions';
import { type FieldType } from '../ShareText/type';
import PdfPreview from './PdfPreview';
import { useSharePdfExport } from './useSharePdfExport';

const DEFAULT_FIELD_VALUE: FieldType = {
  includeTool: true,
  includeUser: true,
  withRole: true,
  withSystemRole: false,
};

const styles = createStaticStyles(({ css, cssVar }) => ({
  updating: css`
    pointer-events: none;

    position: absolute;
    z-index: 10;
    inset-block-start: 60px;
    inset-inline-start: 50%;
    transform: translateX(-50%);

    display: flex;
    gap: 8px;
    align-items: center;

    height: 32px;
    padding-inline: ${densityVars.contentGap};
    border-radius: 16px;

    font-size: 12px;
    color: ${cssVar.colorBgContainer};

    background: ${cssVar.colorText};
    box-shadow: ${cssVar.boxShadowSecondary};
  `,
  updatingSpinner: css`
    width: 10px;
    height: 10px;
    border: 2px solid color-mix(in srgb, ${cssVar.colorBgContainer} 35%, transparent);
    border-block-start-color: ${cssVar.colorBgContainer};
    border-radius: 50%;

    animation: share-pdf-spin 800ms linear infinite;

    @keyframes share-pdf-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  `,
}));

const SharePdf = memo<{ message?: UIChatMessage }>(({ message }) => {
  const [fieldValue, setFieldValue] = useState(DEFAULT_FIELD_VALUE);
  const [downloadError, setDownloadError] = useState<InlineErrorState | null>(null);
  const { t } = useTranslation(['chat', 'common']);

  const {
    downloadPdf,
    error,
    isDownloadReady,
    isEmpty,
    isIncomplete,
    messageCount,
    pdfData,
    regenerate,
  } = useSharePdfExport(fieldValue, message);

  const handleDownload = async () => {
    if (!isDownloadReady) return;
    setDownloadError(null);
    try {
      await downloadPdf();
      toast.success(t('shareModal.downloadSuccess'));
    } catch (cause) {
      setDownloadError(toInlineError(t('shareModal.downloadFailedRetry'), cause));
    }
  };

  const showError = isIncomplete || !!error;

  return (
    <ExportLayout
      actions={
        <Button
          disabled={!isDownloadReady}
          icon={DownloadIcon}
          variant={'primary'}
          onClick={handleDownload}
        >
          {t('shareModal.actions.download')}
        </Button>
      }
      meta={
        downloadError ? (
          <InlineErrorText detail={downloadError.detail}>{downloadError.summary}</InlineErrorText>
        ) : (
          [t('shareModal.meta.messages', { count: messageCount }), '.pdf'].join(' · ')
        )
      }
      overlay={
        pdfData &&
        !isDownloadReady &&
        !showError && (
          <div aria-live={'polite'} className={styles.updating} role={'status'}>
            <span className={styles.updatingSpinner} />
            {t('shareModal.pdfUpdating')}
          </div>
        )
      }
      toolbar={
        <TextOptions
          value={fieldValue}
          onChange={(value) => {
            setDownloadError(null);
            setFieldValue(value);
          }}
        />
      }
    >
      {isEmpty ? (
        <Center height={'100%'} paddingBlock={48}>
          <Text type={'secondary'}>{t('shareModal.noPdfData')}</Text>
        </Center>
      ) : showError ? (
        <Center height={'100%'} paddingBlock={48}>
          <Flexbox align={'center'} gap={12} style={{ maxWidth: 360, textAlign: 'center' }}>
            <Text strong>{t('shareModal.pdfGenerationError')}</Text>
            <Text type={'secondary'}>
              {isIncomplete
                ? t('shareModal.pdfToolLoadError')
                : t('shareModal.pdfErrorDescription')}
            </Text>
            <Button icon={RotateCwIcon} onClick={regenerate}>
              {t('retry', { ns: 'common' })}
            </Button>
          </Flexbox>
        </Center>
      ) : (
        <PdfPreview isUpdating={!isDownloadReady} pdfData={pdfData} />
      )}
    </ExportLayout>
  );
});

export default SharePdf;
