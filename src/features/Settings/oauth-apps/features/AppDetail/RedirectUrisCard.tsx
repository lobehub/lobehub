'use client';

import { ActionIcon, Button, Flexbox, Input, Text } from '@lobehub/ui';
import { Form, useForm } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';
import { type OAuthAppItem, type UpdateOAuthAppParams } from '@/types/oauthApp';

import {
  MAX_OAUTH_REDIRECT_URIS,
  normalizeRedirectUris,
  redirectUriListMessageKey,
  redirectUriMessageKey,
} from '../../redirectUris';
import SectionCard from './SectionCard';

const styles = stylex.create({
  empty: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadius,
  },
  fieldError: { fontSize: '12px', color: cssVar.colorError },
  listError: {
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.5,
    color: cssVar.colorError,
  },
  uri: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '13px',
    overflowWrap: 'anywhere',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface RedirectUrisValues {
  redirectUris: string[];
}

interface RedirectUrisCardProps {
  canEdit: boolean;
  detail: OAuthAppItem;
  onSubmit: (value: UpdateOAuthAppParams) => Promise<void>;
}

/**
 * The redirect URIs a web app may send users back to. A freshly created app has
 * none, which is a legitimate "not yet configured" state: it reads as the next
 * setup step with its own button, not as a warning competing with the one-time
 * secret card above it. Once the editor is open, a save needs at least one URI.
 */
const RedirectUrisCard: FC<RedirectUrisCardProps> = ({ canEdit, detail, onSubmit }) => {
  const { t } = useTranslation('auth');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const saved = detail.redirectUris ?? [];

  const handleFinish = async ({ redirectUris }: RedirectUrisValues) => {
    setSaving(true);
    try {
      await onSubmit({ redirectUris: normalizeRedirectUris(redirectUris ?? []) });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const form = useForm<RedirectUrisValues>({ onSubmit: handleFinish });

  const startEditing = () => {
    form.reset({ redirectUris: saved.length > 0 ? saved : [''] });
    setEditing(true);
  };

  return (
    <SectionCard
      title={t('oauthApp.redirectUris.title')}
      extra={
        !editing &&
        saved.length > 0 && (
          <Button
            disabled={!canEdit}
            icon={<PencilIcon size="1em" />}
            size={'small'}
            onClick={startEditing}
          >
            {t('oauthApp.detail.edit')}
          </Button>
        )
      }
    >
      {editing ? (
        <Form form={form} layout={'vertical'}>
          <Flexbox gap={12}>
            <Text style={{ fontSize: 12 }} type={'secondary'}>
              {t('oauthApp.form.redirectUris.extra')}
            </Text>

            <Form.List name={'redirectUris'}>
              {({ fields, add, remove }) => (
                <Flexbox gap={8}>
                  {fields.map((field) => (
                    <Flexbox horizontal align={'flex-start'} gap={8} key={field.key}>
                      <Form.Field
                        bare
                        name={`redirectUris.${field.index}`}
                        render={({ error, onBlur, onChange, value }) => (
                          <Flexbox flex={1} gap={4}>
                            <Input
                              aria-invalid={error ? true : undefined}
                              placeholder={t('oauthApp.form.redirectUris.placeholder')}
                              value={value}
                              onBlur={onBlur}
                              onChange={(e) => onChange(e.target.value)}
                            />
                            {error && <div {...stylex.props(styles.fieldError)}>{error}</div>}
                          </Flexbox>
                        )}
                        validate={(value?: string) => {
                          const messageKey = redirectUriMessageKey(value);
                          return messageKey ? t(messageKey) : undefined;
                        }}
                      />
                      <ActionIcon
                        aria-label={t('oauthApp.redirectUris.remove')}
                        icon={Trash2Icon}
                        style={{ marginTop: 4 }}
                        title={t('oauthApp.redirectUris.remove')}
                        onClick={() => remove(field.index)}
                      />
                    </Flexbox>
                  ))}

                  <Form.Field
                    bare
                    name={'redirectUris'}
                    render={({ error }) =>
                      error ? <div {...stylex.props(styles.listError)}>{error}</div> : null
                    }
                    validate={(values?: (string | undefined)[]) => {
                      const messageKey = redirectUriListMessageKey(values);
                      return messageKey
                        ? t(messageKey, { count: MAX_OAUTH_REDIRECT_URIS })
                        : undefined;
                    }}
                  />

                  <Button
                    block
                    disabled={fields.length >= MAX_OAUTH_REDIRECT_URIS}
                    icon={<PlusIcon size="1em" />}
                    onClick={() => add('')}
                  >
                    {t('oauthApp.redirectUris.add')}
                  </Button>
                  {fields.length >= MAX_OAUTH_REDIRECT_URIS && (
                    <Text style={{ fontSize: 12 }} type={'secondary'}>
                      {t('oauthApp.redirectUris.limitReached', { count: MAX_OAUTH_REDIRECT_URIS })}
                    </Text>
                  )}
                </Flexbox>
              )}
            </Form.List>

            <Flexbox horizontal gap={8} justify={'flex-end'}>
              <Button onClick={() => setEditing(false)}>{t('oauthApp.detail.cancel')}</Button>
              <Button htmlType={'submit'} loading={saving} variant={'primary'}>
                {t('oauthApp.detail.save')}
              </Button>
            </Flexbox>
          </Flexbox>
        </Form>
      ) : saved.length > 0 ? (
        <Flexbox gap={6}>
          {saved.map((uri) => (
            <div {...stylex.props(styles.uri)} key={uri}>
              {uri}
            </div>
          ))}
        </Flexbox>
      ) : (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.empty).className}
          gap={16}
          justify={'space-between'}
        >
          <Text type={'secondary'}>{t('oauthApp.redirectUris.empty')}</Text>
          <Button
            disabled={!canEdit}
            icon={<PlusIcon size="1em" />}
            style={{ flex: 'none' }}
            onClick={startEditing}
          >
            {t('oauthApp.redirectUris.add')}
          </Button>
        </Flexbox>
      )}
    </SectionCard>
  );
};

export default RedirectUrisCard;
