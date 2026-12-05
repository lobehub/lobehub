'use client';

import {
  Alert,
  Button,
  createModal,
  Flexbox,
  Highlighter,
  type ModalInstance,
  Segmented,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as translate } from 'i18next';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import { curlExamples } from '@/features/AgentWebhook/endpoint';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  value: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

const Field = ({
  children,
  hint,
  label,
}: {
  children: ReactNode;
  hint?: string;
  label: string;
}) => (
  <Flexbox gap={6}>
    <Text weight={500}>{label}</Text>
    {children}
    {hint && <span {...stylex.props(styles.hint)}>{hint}</span>}
  </Flexbox>
);

export type KeyPanelMode = 'header' | 'singleUrl';

export interface TriggerKeyPanelProps {
  defaultMode?: KeyPanelMode;
  endpoint: string;
  /** Shown once on creation or key rotation; stored encrypted and never returned again. */
  secret: string;
}

/**
 * Displays a newly issued webhook key in two task-oriented modes:
 * 1. Single URL (`?key=`) — one click to copy for no-code / SaaS tools without custom headers.
 * 2. URL + Header — separate endpoint, Bearer key, and ready-to-run curl for developers.
 */
export const TriggerKeyPanel = ({
  defaultMode = 'singleUrl',
  endpoint,
  secret,
}: TriggerKeyPanelProps) => {
  const { t } = useTranslation(['setting', 'agent']);
  const [mode, setMode] = useState<KeyPanelMode>(defaultMode);
  const fullUrl = `${endpoint}?key=${encodeURIComponent(secret)}`;

  return (
    <Flexbox gap={14}>
      <Segmented
        block
        value={mode}
        options={[
          { label: t('triggers.keyPanel.singleUrlTab'), value: 'singleUrl' },
          { label: t('triggers.keyPanel.headerTab'), value: 'header' },
        ]}
        onChange={(value) => setMode(value as KeyPanelMode)}
      />

      {mode === 'singleUrl' ? (
        <Flexbox gap={12}>
          <Alert showIcon description={t('triggers.keyPanel.singleUrlWarn')} type={'warning'} />
          <Field
            hint={t('triggers.drawer.urlOnlyHint')}
            label={t('triggers.keyPanel.singleUrlLabel')}
          >
            <CopyableLabel wrap className={stylex.props(styles.value).className} value={fullUrl} />
          </Field>
        </Flexbox>
      ) : (
        <Flexbox gap={14}>
          <Field
            hint={t('webhook.endpoint.hint', { ns: 'agent' })}
            label={t('webhook.endpoint.label', { ns: 'agent' })}
          >
            <CopyableLabel wrap className={stylex.props(styles.value).className} value={endpoint} />
          </Field>
          <Field label={t('webhook.key.label', { ns: 'agent' })}>
            <Alert
              showIcon
              description={t('webhook.key.onceHint', { ns: 'agent' })}
              type={'warning'}
            />
            <CopyableLabel wrap className={stylex.props(styles.value).className} value={secret} />
          </Field>
          <Field label={t('webhook.created.tryIt', { ns: 'agent' })}>
            <Highlighter wrap language={'bash'}>
              {curlExamples(endpoint, secret).text}
            </Highlighter>
          </Field>
        </Flexbox>
      )}
    </Flexbox>
  );
};

const RotatedKeyModalBody = (props: TriggerKeyPanelProps) => {
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  return (
    <Flexbox gap={16}>
      <TriggerKeyPanel {...props} />
      <Button block variant={'primary'} onClick={() => close()}>
        {t('webhook.created.done')}
      </Button>
    </Flexbox>
  );
};

/** Show a newly rotated webhook key once, with both Single URL and Header modes. */
export const openTriggerKeyModal = (props: TriggerKeyPanelProps): ModalInstance =>
  createModal({
    content: <RotatedKeyModalBody {...props} />,
    footer: null,
    maskClosable: false,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate('webhook.key.newTitle', { ns: 'agent' }),
    width: 'min(92vw, 560px)',
  });
