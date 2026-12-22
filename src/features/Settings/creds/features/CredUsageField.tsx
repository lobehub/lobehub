'use client';

import { TextArea } from '@lobehub/ui';
import { Form } from '@lobehub/ui/form';
import { useTranslation } from 'react-i18next';

export const CredUsageField = ({ disabled }: { disabled?: boolean }) => {
  const { t } = useTranslation('setting');

  return (
    <Form.Field desc={t('creds.form.usageHint')} label={t('creds.form.usage')} name="description">
      <TextArea disabled={disabled} placeholder={t('creds.form.usagePlaceholder')} rows={2} />
    </Form.Field>
  );
};
