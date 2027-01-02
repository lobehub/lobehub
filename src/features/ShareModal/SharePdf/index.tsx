import { type UIChatMessage } from '@lobechat/types';
import { Button, Center, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DownloadIcon, RotateCwIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { densityTokens } from '@/styles/density.stylex';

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

const spin = stylex.keyframes({
  to: {
    transform: 'rotate(360deg)',
  },
});

const styles = stylex.create({
  updating: {
    pointerEvents: 'none',

    position: 'absolute',
    zIndex: 10,
    insetBlockStart: '60px',
    insetInlineStart: '50%',
    transform: 'translateX(-50%)',

    display: 'flex',
    gap: '8px',
    alignItems: 'center',

    height: '32px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: '16px',

    fontSize: '12px',
    color: cssVar.colorBgContainer,

    backgroundColor: cssVar.colorText,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  updatingSpinner: {
    width: '10px',
    height: '10px',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 35%, transparent)`,
    borderBlockStartColor: cssVar.colorBgContainer,
    borderRadius: '50%',

    animationName: { 'default': spin, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: { 'default': '800ms', '@media (prefers-reduced-motion: reduce)': '0s' },
    animationTimingFunction: {
      'default': 'linear',
      '@media (prefers-reduced-motion: reduce)': 'ease',
    },
    animationIterationCount: {
      'default': 'infinite',
      '@media (prefers-reduced-motion: reduce)': 1,
    },
  },
});

const SharePdf = memo<{ message?: UIChatMessage }>(({ message }) => {
  const [fieldValue, setFieldValue] = useState(DEFAULT_FIELD_VALUE);
  const [downloadError, setDownloadError] = useState<InlineErrorState | null>(null);
  const { t } = useTranslation(['chat', 'common']);

  const { downloadPdf, error, isEmpty, loading, messageCount, pdfData, regenerate } =
    useSharePdfExport(fieldValue, message);

  const handleDownload = async () => {
    setDownloadError(null);
    try {
      await downloadPdf();
      toast.success(t('shareModal.downloadSuccess'));
    } catch (cause) {
      setDownloadError(toInlineError(t('shareModal.downloadFailedRetry'), cause));
    }
  };

  const showError = error && !loading;

  return (
    <ExportLayout
      actions={
        <Button
          disabled={!pdfData || loading || !!error}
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
        loading &&
        pdfData && (
          <div aria-live={'polite'} role={'status'} {...stylex.props(styles.updating)}>
            <span {...stylex.props(styles.updatingSpinner)} />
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
            <Text type={'secondary'}>{t('shareModal.pdfErrorDescription')}</Text>
            <Button icon={RotateCwIcon} onClick={regenerate}>
              {t('retry', { ns: 'common' })}
            </Button>
          </Flexbox>
        </Center>
      ) : (
        <PdfPreview pdfData={pdfData} />
      )}
    </ExportLayout>
  );
});

export default SharePdf;
