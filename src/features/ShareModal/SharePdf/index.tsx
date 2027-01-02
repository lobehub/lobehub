import { type UIChatMessage } from '@lobechat/types';
import { Button, Center, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DownloadIcon, RotateCwIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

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
  const [isSaving, setIsSaving] = useState(false);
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
    setIsSaving(true);
    try {
      if (await downloadPdf()) toast.success(t('shareModal.downloadSuccess'));
      else toast.error(t('shareModal.pdfToolLoadError'));
    } catch {
      toast.error(t('shareModal.downloadFailedRetry'));
    }
    setIsSaving(false);
  };

  const showError = isIncomplete || error !== null;

  return (
    <ExportLayout
      meta={[t('shareModal.meta.messages', { count: messageCount }), '.pdf'].join(' · ')}
      toolbar={<TextOptions value={fieldValue} onChange={setFieldValue} />}
      actions={
        <Button
          disabled={!isDownloadReady}
          icon={DownloadIcon}
          loading={isSaving}
          variant={'primary'}
          onClick={handleDownload}
        >
          {t('shareModal.actions.download')}
        </Button>
      }
      overlay={
        pdfData &&
        !isDownloadReady &&
        !showError && (
          <div aria-live={'polite'} role={'status'} {...stylex.props(styles.updating)}>
            <span {...stylex.props(styles.updatingSpinner)} />
            {t('shareModal.pdfUpdating')}
          </div>
        )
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
