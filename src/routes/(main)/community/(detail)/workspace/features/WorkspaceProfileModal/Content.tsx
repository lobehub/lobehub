'use client';

import { OFFICIAL_URL } from '@lobechat/const';
import {
  Accordion,
  Button,
  Center,
  cssVar,
  Flexbox,
  Icon,
  Input,
  Spin,
  Text,
  TextArea,
  toast,
  Tooltip,
  Upload,
  useModalContext,
} from '@lobehub/ui';
import { Form, useForm, useWatch } from '@lobehub/ui/form';
import { CircleHelp, Globe, ImagePlus, Trash2 } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  checkCommunityWorkspaceNamespaceAvailable,
  isCommunityWorkspaceNamespaceTakenError,
  setupCommunityWorkspaceProfile,
  updateCommunityWorkspaceProfile,
} from '@/business/client/services/communityWorkspaceProfile';
import AvatarUpload from '@/components/AvatarUpload';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import { useFileStore } from '@/store/file';
import type { DiscoverUserInfo } from '@/types/discover';

import { getNamespaceError, isNamespaceFormatValid, isWebsiteUrlValid } from './validation';

interface FormValues {
  description?: string;
  displayName: string;
  namespace?: string;
  websiteUrl?: string;
}

interface ContentProps {
  onSuccess?: () => void | Promise<void>;
  user: DiscoverUserInfo;
}

const trimOptional = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed || undefined;
};

const MAX_FILE_SIZE = 2 * 1024 * 1024;
const ORGANIZATION_URL_PREFIX = `${OFFICIAL_URL.replace(/^https?:\/\//, '')}/community/org/`;

const normalizeNamespace = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^-|-$/g, '')
    .slice(0, 32);

type NamespaceAvailability = 'available' | 'checking' | 'idle' | 'taken';

export const Content = memo<ContentProps>(({ user, onSuccess }) => {
  const { t } = useTranslation('discover');

  const { close } = useModalContext();
  const form = useForm<FormValues>({
    initialValues: {
      description: user.description ?? undefined,
      displayName: user.displayName ?? user.userName ?? user.namespace,
      namespace: user.namespace || normalizeNamespace(user.displayName ?? user.userName ?? ''),
      websiteUrl: user.socialLinks?.website,
    },
  });
  const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user.avatarUrl ?? null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [bannerUrl, setBannerUrl] = useState<string | null>(user.bannerUrl ?? null);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  /**
   * Upload and save failures render beside the control that caused them: the modal stays
   * open, so a corner toast would sit far from the avatar / banner / Save button.
   */
  const [avatarError, setAvatarError] = useState('');
  const [bannerError, setBannerError] = useState<InlineErrorState | null>(null);
  const [saveError, setSaveError] = useState<InlineErrorState | null>(null);
  const isSetup = !user.namespace;

  // Live namespace-availability check (setup only — the handle is immutable once
  // set). Mirrors the workspace create wizard's slug check: debounce, only probe
  // a well-formed handle, and treat it purely as a UX hint — the setup mutation
  // still rejects a taken handle on submit.
  const namespaceValue = useWatch(form, 'namespace');
  const displayNameValue = useWatch(form, 'displayName');
  const trimmedNamespace = (namespaceValue ?? '').trim();
  const [namespaceAvailability, setNamespaceAvailability] = useState<NamespaceAvailability>('idle');

  useEffect(() => {
    if (!isSetup || !isNamespaceFormatValid(trimmedNamespace)) {
      setNamespaceAvailability('idle');
      return;
    }
    setNamespaceAvailability('checking');
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const available = await checkCommunityWorkspaceNamespaceAvailable(trimmedNamespace);
        if (!cancelled) setNamespaceAvailability(available ? 'available' : 'taken');
      } catch {
        // Transient error — don't block; the setup mutation guards uniqueness.
        if (!cancelled) setNamespaceAvailability('idle');
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isSetup, trimmedNamespace]);

  const namespaceStatusNode = useMemo(() => {
    if (!isSetup || namespaceAvailability === 'idle') return null;
    const color = {
      available: cssVar.colorSuccess,
      checking: cssVar.colorTextSecondary,
      taken: cssVar.colorError,
    }[namespaceAvailability];
    return (
      <Flexbox horizontal align="center" gap={6} style={{ color, fontSize: 12 }}>
        {namespaceAvailability === 'checking' && <Spin size={13} />}
        {
          // Static keys, so type-check fails if a status loses its copy.
          {
            available: t('user.workspaceProfile.fields.namespace.available'),
            checking: t('user.workspaceProfile.fields.namespace.checking'),
            taken: t('user.workspaceProfile.fields.namespace.taken'),
          }[namespaceAvailability]
        }
      </Flexbox>
    );
  }, [isSetup, namespaceAvailability, t]);

  const handleAvatarUpload = useCallback(
    async (file: File) => {
      setAvatarError('');
      if (file.size > MAX_FILE_SIZE) {
        setAvatarError(t('user.workspaceProfile.errors.fileTooLarge'));
        return;
      }

      setAvatarUploading(true);
      try {
        const result = await uploadWithProgress({
          file,
          owner: { kind: 'workspace', type: 'avatar' },
        });
        if (!result?.url) {
          setAvatarError(t('user.workspaceProfile.errors.uploadFailedRetry'));
          return;
        }
        setAvatarUrl(
          result.url.startsWith('/') ? `${window.location.origin}${result.url}` : result.url,
        );
      } catch (error) {
        console.error('[WorkspaceProfileModal] Avatar upload failed:', error);
        setAvatarError(t('user.workspaceProfile.errors.uploadFailedRetry'));
      } finally {
        setAvatarUploading(false);
      }
    },
    [t, uploadWithProgress],
  );

  const handleBannerUpload = useCallback(
    async (file: File) => {
      setBannerError(null);
      if (file.size > MAX_FILE_SIZE) {
        setBannerError(toInlineError(t('user.workspaceProfile.errors.fileTooLarge')));
        return;
      }

      setBannerUploading(true);
      try {
        const result = await uploadWithProgress({
          file,
          owner: { kind: 'workspace', type: 'avatar' },
        });
        if (!result?.url) {
          setBannerError(toInlineError(t('user.workspaceProfile.errors.uploadFailedRetry')));
          return;
        }
        const url = result.url.startsWith('/')
          ? `${window.location.origin}${result.url}`
          : result.url;
        setBannerUrl(url);
      } catch (error) {
        console.error('[WorkspaceProfileModal] Banner upload failed:', error);
        setBannerError(toInlineError(t('user.workspaceProfile.errors.uploadFailedRetry'), error));
      } finally {
        setBannerUploading(false);
      }
    },
    [t, uploadWithProgress],
  );

  const handleSave = useCallback(async () => {
    if (loading) return;

    const { valid } = await form.validate();
    if (!valid) return;
    const values = form.getValues();

    // The namespace field already shows the red "taken" status and the Save button is disabled.
    if (isSetup && namespaceAvailability === 'taken') return;

    setSaveError(null);
    setLoading(true);
    try {
      const profile = {
        avatarUrl,
        bannerUrl,
        description: trimOptional(values.description),
        displayName: values.displayName.trim(),
        websiteUrl: trimOptional(values.websiteUrl),
      };

      if (isSetup) {
        await setupCommunityWorkspaceProfile({
          ...profile,
          namespace: values.namespace!.trim(),
        });
      } else {
        await updateCommunityWorkspaceProfile(profile);
      }

      toast.success(
        t(isSetup ? 'user.workspaceProfile.setup.success' : 'user.workspaceProfile.success'),
      );
      await onSuccess?.();
      close();
    } catch (error) {
      console.error('[WorkspaceProfileModal] Failed to update workspace profile:', error);
      // Surface a namespace conflict (e.g. the handle was claimed between the
      // live check and submit) as a taken-handle message instead of a generic one.
      if (isSetup && isCommunityWorkspaceNamespaceTakenError(error)) {
        // Rendered as the red status under the namespace field (namespaceStatusNode)
        setNamespaceAvailability('taken');
      } else {
        setSaveError(toInlineError(t('user.workspaceProfile.errors.saveFailed'), error));
      }
    } finally {
      setLoading(false);
    }
  }, [avatarUrl, bannerUrl, close, form, isSetup, loading, namespaceAvailability, onSuccess, t]);

  const optionalContent = useMemo(
    () => (
      <>
        <Form.Field
          label={t('user.workspaceProfile.fields.websiteUrl')}
          name="websiteUrl"
          validate={(value?: string) =>
            value && !isWebsiteUrlValid(value) ? t('user.workspaceProfile.errors.url') : undefined
          }
        >
          <Input
            placeholder={t('user.workspaceProfile.fields.websiteUrl.placeholder')}
            prefix={<Icon color={cssVar.colorTextSecondary} icon={Globe} />}
          />
        </Form.Field>

        <Form.Field
          label={
            <Flexbox horizontal align="center" gap={4}>
              {t('user.workspaceProfile.fields.bannerUrl')}
              <Tooltip title={t('user.workspaceProfile.fields.bannerUrl.tooltip')}>
                <CircleHelp size="1em" style={{ cursor: 'help', opacity: 0.5 }} />
              </Tooltip>
            </Flexbox>
          }
        >
          <Flexbox gap={8} width="100%">
            <Upload
              accept="image/*"
              maxCount={1}
              style={{ display: 'block', width: '100%' }}
              onFiles={([file]) => handleBannerUpload(file)}
            >
              <div
                style={{
                  backgroundColor: bannerUrl ? undefined : cssVar.colorFillTertiary,
                  backgroundImage: bannerUrl ? `url(${bannerUrl})` : undefined,
                  backgroundPosition: 'center',
                  backgroundSize: 'cover',
                  borderRadius: cssVar.borderRadiusLG,
                  cursor: 'pointer',
                  height: 160,
                  overflow: 'hidden',
                  position: 'relative',
                  width: '100%',
                }}
              >
                <Center
                  style={{
                    background: bannerUrl ? 'rgba(0,0,0,0.4)' : 'transparent',
                    height: '100%',
                    opacity: bannerUrl ? 0 : 1,
                    transition: 'opacity 0.2s',
                    width: '100%',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.opacity = '1';
                  }}
                  onMouseLeave={(e) => {
                    if (bannerUrl) e.currentTarget.style.opacity = '0';
                  }}
                >
                  <Flexbox align="center" gap={8}>
                    <ImagePlus
                      size={ICON_SIZE.xxl}
                      style={{ color: bannerUrl ? '#fff' : cssVar.colorTextSecondary }}
                    />
                    <Text
                      style={{
                        color: bannerUrl ? '#fff' : cssVar.colorTextSecondary,
                        fontSize: 12,
                      }}
                    >
                      {bannerUploading
                        ? t('user.workspaceProfile.fields.bannerUrl.uploading')
                        : t('user.workspaceProfile.fields.bannerUrl.clickToUpload')}
                    </Text>
                  </Flexbox>
                </Center>
              </div>
            </Upload>
            {bannerError && (
              <InlineErrorText detail={bannerError.detail}>{bannerError.summary}</InlineErrorText>
            )}
            {bannerUrl && (
              <Flexbox horizontal align="center" gap={8} justify="flex-end">
                <Text
                  style={{
                    color: cssVar.colorError,
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setBannerUrl(null);
                  }}
                >
                  <Flexbox horizontal align="center" gap={4}>
                    <Trash2 size="1em" />
                    {t('user.workspaceProfile.fields.bannerUrl.remove')}
                  </Flexbox>
                </Text>
              </Flexbox>
            )}
          </Flexbox>
        </Form.Field>
      </>
    ),
    [bannerError, bannerUploading, bannerUrl, handleBannerUpload, t],
  );

  return (
    <Flexbox gap={20} padding={24}>
      <Form form={form} layout="vertical">
        <Flexbox horizontal gap={24}>
          <Flexbox flex={1}>
            <Form.Field
              label={t('user.workspaceProfile.fields.displayName')}
              name="displayName"
              required={t('user.workspaceProfile.errors.displayName')}
              validate={(value?: string) =>
                value && value.length > 50
                  ? t('user.workspaceProfile.fields.displayName.maxLength')
                  : undefined
              }
            >
              <Input
                maxLength={50}
                placeholder={t('user.workspaceProfile.fields.displayName.placeholder')}
                suffix={`${displayNameValue?.length ?? 0} / 50`}
              />
            </Form.Field>
          </Flexbox>

          <Flexbox align="center" gap={6} style={{ maxWidth: 120 }}>
            <AvatarUpload
              allowDelete={!!avatarUrl}
              loading={avatarUploading}
              shape="square"
              size={80}
              value={avatarUrl || undefined}
              onDelete={() => setAvatarUrl(null)}
              onUpload={handleAvatarUpload}
            />
            {avatarError && (
              <Text style={{ color: cssVar.colorError, fontSize: 12, textAlign: 'center' }}>
                {avatarError}
              </Text>
            )}
          </Flexbox>
        </Flexbox>

        {isSetup && (
          <Form.Field
            extra={namespaceStatusNode}
            label={t('user.workspaceProfile.fields.namespace')}
            name="namespace"
            required={t('user.workspaceProfile.errors.namespace.required')}
            validate={(value?: string) => {
              if (!value) return;
              const error = getNamespaceError(value);
              if (error) return t(`user.workspaceProfile.errors.namespace.${error}`);
            }}
          >
            <Input
              maxLength={32}
              placeholder={t('user.workspaceProfile.fields.namespace.placeholder')}
              prefix={ORGANIZATION_URL_PREFIX}
              suffix={`${namespaceValue?.length ?? 0} / 32`}
            />
          </Form.Field>
        )}

        <Form.Field
          label={t('user.workspaceProfile.fields.description')}
          name="description"
          validate={(value?: string) =>
            value && value.length > 200
              ? t('user.workspaceProfile.fields.description.maxLength')
              : undefined
          }
        >
          <TextArea
            showCount
            maxLength={200}
            placeholder={t('user.workspaceProfile.fields.description.placeholder')}
            rows={3}
          />
        </Form.Field>

        <Accordion
          keepMounted
          defaultValue={isSetup ? [] : ['optional']}
          indicatorPlacement="end"
          styles={{ trigger: { paddingInline: 0 } }}
          variant="borderless"
          items={[
            {
              children: optionalContent,
              key: 'optional',
              title: t('user.workspaceProfile.optional.toggle'),
            },
          ]}
        />
      </Form>

      {saveError && (
        <InlineErrorText detail={saveError.detail}>{saveError.summary}</InlineErrorText>
      )}
      <Flexbox horizontal gap={8} justify="flex-end">
        <Button disabled={loading} onClick={close}>
          {t('user.workspaceProfile.cancel')}
        </Button>
        <Button
          disabled={isSetup && namespaceAvailability === 'taken'}
          loading={loading}
          variant="primary"
          onClick={handleSave}
        >
          {t(isSetup ? 'user.workspaceProfile.setup.save' : 'user.workspaceProfile.save')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

Content.displayName = 'WorkspaceProfileModalContent';
