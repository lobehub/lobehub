'use client';

import { BRANDING_EMAIL } from '@lobechat/business-const';
import { isDesktop } from '@lobechat/const';
import { Button, Flexbox, Icon, Input, Text, toast, Upload, useModalContext } from '@lobehub/ui';
import { Form, useForm, useWatch } from '@lobehub/ui/form';
import { ImagePlus, Send } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import TextArea from '@/components/TextArea';
import { lambdaClient } from '@/libs/trpc/client';
import { useFileStore } from '@/store/file';
import { userProfileSelectors } from '@/store/user/selectors';
import { useUserStore } from '@/store/user/store';

import DiagnosticsField from './DiagnosticsField';
import type { FeedbackInitialValues } from './types';

interface FeedbackContentProps {
  initialValues?: FeedbackInitialValues;
}

interface FormValues {
  message: string;
  title: string;
}

const FeedbackContent = memo<FeedbackContentProps>(({ initialValues }) => {
  const { t } = useTranslation('common');

  const { close } = useModalContext();
  const form = useForm<FormValues>({ initialValues: { message: '', title: '', ...initialValues } });
  const title = useWatch(form, 'title');

  const [loading, setLoading] = useState(false);
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  /**
   * The modal stays open on failure, so the screenshot refusal shows under the upload button and
   * a failed submit shows above the Submit button, not in a corner toast.
   */
  const [screenshotError, setScreenshotError] = useState('');
  const [submitError, setSubmitError] = useState<InlineErrorState | null>(null);

  const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);
  const userEmail = useUserStore(userProfileSelectors.email);

  const handleScreenshotUpload = useCallback(
    async (file: File) => {
      const MAX_SIZE = 5 * 1024 * 1024; // 5MB
      setScreenshotError('');
      if (file.size > MAX_SIZE) {
        setScreenshotError(t('feedback.errors.fileTooLarge'));
        return;
      }

      setUploadingScreenshot(true);
      try {
        const result = await uploadWithProgress({
          file,
          owner: { kind: 'feedback', type: 'other' },
        });
        if (result?.url) {
          setScreenshotUrl(result.url);
          toast.success(t('feedback.screenshotUploaded'));
        }
      } catch (error) {
        console.error('[FeedbackModal] Screenshot upload failed:', error);
        setScreenshotError(t('feedback.errors.uploadFailed'));
      } finally {
        setUploadingScreenshot(false);
      }
    },
    [t, uploadWithProgress],
  );

  const handleRemoveScreenshot = useCallback(() => {
    setScreenshotUrl(null);
  }, []);

  const handleSubmit = useCallback(async () => {
    try {
      const { valid } = await form.validate();
      if (!valid) return;
      const values = form.getValues();
      setLoading(true);
      setSubmitError(null);

      await lambdaClient.market.submitFeedback.mutate({
        clientInfo: {
          language: navigator.language,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          url: window.location.href,
          userAgent: navigator.userAgent,
        },
        email: userEmail || undefined,
        message: values.message,
        screenshotUrl: screenshotUrl || undefined,
        title: values.title,
      });

      toast.success(t('feedback.success'));
      form.reset();
      setScreenshotUrl(null);
      close();
    } catch (error: any) {
      console.error('[FeedbackModal] Submission failed:', error);
      setSubmitError(toInlineError(t('feedback.errors.submitFailed'), error));
    } finally {
      setLoading(false);
    }
  }, [close, form, screenshotUrl, t, userEmail]);

  const handleCancel = useCallback(() => {
    form.reset();
    setScreenshotUrl(null);
    close();
  }, [close, form]);

  return (
    <Flexbox gap={16}>
      <p style={{ color: 'var(--colorTextSecondary)', fontSize: 14, margin: 0 }}>
        <Trans
          i18nKey="feedback.emailContact"
          ns="common"
          values={{ email: BRANDING_EMAIL.business }}
          components={{
            email: (
              <a
                href={`mailto:${BRANDING_EMAIL.business}`}
                rel="noopener noreferrer"
                style={{ color: 'inherit', textDecoration: 'underline' }}
                target="_blank"
              />
            ),
          }}
        />
      </p>

      <Form form={form} gap={0} layout="vertical">
        <Form.Field
          label={t('feedback.fields.title.label')}
          name="title"
          required={t('feedback.fields.title.required')}
          validate={(value: string) =>
            value.length > 200 ? t('feedback.fields.title.maxLength') : undefined
          }
        >
          <Input
            maxLength={200}
            placeholder={t('feedback.fields.title.placeholder')}
            suffix={`${title?.length ?? 0} / 200`}
          />
        </Form.Field>

        <Form.Field
          label={t('feedback.fields.message.label')}
          name="message"
          required={t('feedback.fields.message.required')}
          validate={(value: string) =>
            value.length > 5000 ? t('feedback.fields.message.maxLength') : undefined
          }
        >
          <TextArea
            showCount
            maxLength={5000}
            placeholder={t('feedback.fields.message.placeholder')}
            rows={6}
          />
        </Form.Field>

        <Form.Field label={t('feedback.fields.screenshot.label')} style={{ marginBottom: 0 }}>
          <Flexbox gap={8}>
            {screenshotUrl ? (
              <Flexbox gap={8}>
                <img
                  alt="Screenshot"
                  src={screenshotUrl}
                  style={{ borderRadius: 8, maxHeight: 200, maxWidth: '100%' }}
                />
                <Button danger disabled={uploadingScreenshot} onClick={handleRemoveScreenshot}>
                  {t('feedback.fields.screenshot.remove')}
                </Button>
              </Flexbox>
            ) : (
              <Upload accept="image/*" onFiles={([file]) => handleScreenshotUpload(file)}>
                <Button icon={<Icon icon={ImagePlus} />} loading={uploadingScreenshot}>
                  {uploadingScreenshot
                    ? t('feedback.fields.screenshot.uploading')
                    : t('feedback.fields.screenshot.upload')}
                </Button>
              </Upload>
            )}
          </Flexbox>
          {screenshotError && (
            <Text fontSize={12} role={'alert'} style={{ marginTop: 8 }} type={'danger'}>
              {screenshotError}
            </Text>
          )}
          <p style={{ color: 'var(--colorTextSecondary)', fontSize: 12, marginTop: 8 }}>
            {t('feedback.fields.screenshot.hint')}
          </p>
        </Form.Field>

        {isDesktop && <DiagnosticsField />}
      </Form>

      {submitError && (
        <InlineErrorText detail={submitError.detail}>{submitError.summary}</InlineErrorText>
      )}
      <Flexbox horizontal gap={8} justify="flex-end">
        <Button onClick={handleCancel}>{t('cancel')}</Button>
        <Button
          icon={<Icon icon={Send} />}
          loading={loading}
          variant="primary"
          onClick={handleSubmit}
        >
          {t('feedback.submit')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

FeedbackContent.displayName = 'FeedbackContent';

export default FeedbackContent;
