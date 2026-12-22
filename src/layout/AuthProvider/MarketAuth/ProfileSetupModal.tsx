'use client';

import {
  Center,
  confirmModal,
  cssVar,
  Flexbox,
  Icon,
  Input,
  Text,
  TextArea,
  toast,
  Tooltip,
  Upload,
} from '@lobehub/ui';
import { Form, useForm, useWatch } from '@lobehub/ui/form';
import { CircleHelp, Globe, ImagePlus, Trash2 } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import EmojiPicker from '@/components/EmojiPicker';
import ImperativeModal from '@/components/ImperativeModal';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import { lambdaClient } from '@/libs/trpc/client';
import { useFileStore } from '@/store/file';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import SocialConnectButton from './SocialConnectButton';
import { type MarketUserProfile } from './types';
import useSocialConnect, { type ClaimableResources } from './useSocialConnect';

const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2MB limit

interface ProfileSetupModalProps {
  accessToken: string | null;
  /**
   * Default display name to use (typically from OIDC)
   */
  defaultDisplayName?: string;
  /**
   * Whether this is the first-time setup (after initial sign in)
   */
  isFirstTimeSetup?: boolean;
  onClose: () => void;
  /**
   * Callback to show claim resources modal (managed by parent)
   */
  onShowClaimResources?: (resources: ClaimableResources) => void;
  /**
   * Callback when profile is successfully updated
   */
  onSuccess?: (profile: MarketUserProfile) => void;
  open: boolean;
  /**
   * Current user profile (for editing existing profile)
   */
  userProfile?: MarketUserProfile | null;
}

interface FormValues {
  description?: string;
  displayName: string;
  userName: string;
  website?: string;
}

const ProfileSetupModal = memo<ProfileSetupModalProps>(
  ({
    open,
    onClose,
    onShowClaimResources,
    onSuccess,
    accessToken,
    defaultDisplayName,
    userProfile,
    isFirstTimeSetup = false,
  }) => {
    const { t } = useTranslation('marketAuth');

    const form = useForm<FormValues>({
      initialValues: { description: '', displayName: '', userName: '', website: '' },
    });
    const displayName = useWatch(form, 'displayName');
    const userName = useWatch(form, 'userName');
    const [loading, setLoading] = useState(false);
    const locale = useGlobalStore(globalGeneralSelectors.currentLanguage);

    // Check if it's in automatic authorization mode
    const enableMarketTrustedClient = useServerConfigStore(
      serverConfigSelectors.enableMarketTrustedClient,
    );

    // Get the current user's avatar as the default value
    const currentUserAvatar = useUserStore(userProfileSelectors.userAvatar);

    // Avatar state
    const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
    const [avatarUploading, setAvatarUploading] = useState(false);
    /**
     * Upload and save failures render beside the control that caused them: the modal stays
     * open, so a corner toast would sit far from the avatar / banner / footer buttons.
     */
    const [avatarError, setAvatarError] = useState('');
    const [bannerError, setBannerError] = useState<InlineErrorState | null>(null);
    const [submitError, setSubmitError] = useState<InlineErrorState | null>(null);

    // Banner state
    const [bannerUrl, setBannerUrl] = useState<string | null>(null);
    const [bannerUploading, setBannerUploading] = useState(false);

    // Social profiles loading state
    const [isLoadingSocialProfiles, setIsLoadingSocialProfiles] = useState(false);

    // File upload
    const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);

    // Social connect hooks
    const handleClaimableResourcesFound = useCallback(
      (resources: ClaimableResources) => {
        onShowClaimResources?.(resources);
      },
      [onShowClaimResources],
    );

    const githubConnect = useSocialConnect({
      onClaimableResourcesFound: handleClaimableResourcesFound,
      provider: 'github',
    });

    const twitterConnect = useSocialConnect({
      onClaimableResourcesFound: handleClaimableResourcesFound,
      provider: 'twitter',
    });

    // Fetch social profiles when modal opens
    useEffect(() => {
      if (open && !isFirstTimeSetup) {
        const fetchProfiles = async () => {
          setIsLoadingSocialProfiles(true);
          try {
            await Promise.all([githubConnect.fetchProfile(), twitterConnect.fetchProfile()]);
          } finally {
            setIsLoadingSocialProfiles(false);
          }
        };
        fetchProfiles();
      }
    }, [open, isFirstTimeSetup, githubConnect, twitterConnect]);

    // Reset form when modal opens
    useEffect(() => {
      if (open) {
        // For userName default: use existing userName, or generate from displayName
        const existingUserName = userProfile?.userName;
        const existingDisplayName = userProfile?.displayName || defaultDisplayName || '';
        // Generate default userName from displayName (remove invalid chars, lowercase)
        const generatedUserName = existingDisplayName
          .toLowerCase()
          .replaceAll(/[^\w-]/g, '')
          .slice(0, 32);

        form.setValues({
          description: userProfile?.description || '',
          displayName: existingDisplayName,
          userName: existingUserName || generatedUserName,
          website: userProfile?.socialLinks?.website || '',
        });

        // Reset avatar and banner
        // Use avatarUrl from userProfile if available, otherwise use the current user's avatar as default
        setAvatarUrl(userProfile?.avatarUrl || currentUserAvatar || null);
        setBannerUrl(userProfile?.bannerUrl || null);
      }
    }, [open, userProfile, defaultDisplayName, form, currentUserAvatar]);

    // Handle avatar change (emoji)
    const handleAvatarChange = useCallback((emoji: string) => {
      setAvatarUrl(emoji);
    }, []);

    // Handle avatar upload
    const handleAvatarUpload = useCallback(
      async (file: File) => {
        setAvatarError('');
        if (file.size > MAX_FILE_SIZE) {
          setAvatarError(t('profileSetup.errors.fileTooLarge'));
          return;
        }

        setAvatarUploading(true);
        try {
          const result = await uploadWithProgress({
            file,
            owner: { kind: 'user', type: 'avatar' },
          });
          if (result?.url) {
            setAvatarUrl(result.url);
          }
        } catch (error) {
          console.error('[ProfileSetupModal] Avatar upload failed:', error);
          setAvatarError(t('profileSetup.errors.uploadFailed'));
        } finally {
          setAvatarUploading(false);
        }
      },
      [uploadWithProgress, t],
    );

    // Handle avatar delete
    const handleAvatarDelete = useCallback(() => {
      setAvatarUrl(null);
    }, []);

    // Handle banner upload
    const handleBannerUpload = useCallback(
      async (file: File) => {
        setBannerError(null);
        if (file.size > MAX_FILE_SIZE) {
          setBannerError(toInlineError(t('profileSetup.errors.fileTooLarge')));
          return;
        }

        setBannerUploading(true);
        try {
          const result = await uploadWithProgress({
            file,
            owner: { kind: 'user', type: 'avatar' },
          });
          if (result?.url) {
            setBannerUrl(result.url);
          }
        } catch (error) {
          console.error('[ProfileSetupModal] Banner upload failed:', error);
          setBannerError(toInlineError(t('profileSetup.errors.uploadFailed'), error));
        } finally {
          setBannerUploading(false);
        }
      },
      [uploadWithProgress, t],
    );

    // Handle banner delete
    const handleBannerDelete = useCallback(() => {
      setBannerUrl(null);
    }, []);

    const doSubmit = useCallback(async () => {
      // If not in automatic authorization mode, need to validate accessToken
      setSubmitError(null);
      if (!enableMarketTrustedClient && !accessToken) {
        setSubmitError(toInlineError(t('profileSetup.errors.notAuthenticated')));
        return;
      }

      try {
        const { valid } = await form.validate();
        if (!valid) return;
        const values = form.getValues();
        setLoading(true);

        // Build socialLinks from OAuth profiles and website input
        const socialLinks: { github?: string; twitter?: string; website?: string } = {};
        if (githubConnect.profile?.username) socialLinks.github = githubConnect.profile.username;
        if (twitterConnect.profile?.username) socialLinks.twitter = twitterConnect.profile.username;
        if (values.website) socialLinks.website = values.website;

        // Build meta object (socialLinks should be inside meta)
        const meta: {
          bannerUrl?: string;
          description?: string;
          socialLinks?: { github?: string; twitter?: string; website?: string };
        } = {};
        if (values.description) meta.description = values.description;
        if (bannerUrl) meta.bannerUrl = bannerUrl;
        if (Object.keys(socialLinks).length > 0) meta.socialLinks = socialLinks;

        const result = await lambdaClient.market.user.updateUserProfile.mutate({
          avatarUrl: avatarUrl || undefined,
          displayName: values.displayName,
          meta: Object.keys(meta).length > 0 ? meta : undefined,
          userName: values.userName,
        });

        toast.success(t('profileSetup.success'));
        // Cast result.user to MarketUserProfile with required fields
        const userProfile: MarketUserProfile = {
          avatarUrl: result.user?.avatarUrl || avatarUrl || null,
          bannerUrl: bannerUrl || null,
          createdAt: result.user?.createdAt || new Date().toISOString(),
          description: values.description || null,
          displayName: values.displayName || null,
          id: result.user?.id || 0,
          namespace: result.user?.namespace || '',
          socialLinks: Object.keys(socialLinks).length > 0 ? socialLinks : null,
          type: result.user?.type || null,
          userName: values.userName || null,
        };

        // Check for claimable resources after saving (if GitHub is connected)
        if (githubConnect.profile) {
          try {
            const claimResult =
              await lambdaClient.market.socialProfile.scanClaimableResources.query();
            if (claimResult.plugins.length > 0 || claimResult.skills.length > 0) {
              // Close profile modal first, then show claim modal via parent callback
              onSuccess?.(userProfile);
              onClose();
              // Trigger claim modal in parent (MarketAuthProvider)
              onShowClaimResources?.(claimResult);
              return;
            }
          } catch (err) {
            console.error('[ProfileSetupModal] Failed to scan claimable resources:', err);
          }
        }

        onSuccess?.(userProfile);
        onClose();
      } catch (error) {
        console.error('[ProfileSetupModal] Update failed:', error);
        if (error instanceof Error && error.message !== 'Validation failed') {
          // Check for username taken error (tRPC CONFLICT code)
          const errorMessage = error.message || '';
          if (
            errorMessage.toLowerCase().includes('already taken') ||
            errorMessage.includes('CONFLICT')
          ) {
            // Shown under the User ID field; form.setErrors clears it when the user edits it
            form.setErrors({ userName: t('profileSetup.errors.usernameTaken') });
          } else {
            setSubmitError(toInlineError(t('profileSetup.errors.updateFailed'), error));
          }
        }
      } finally {
        setLoading(false);
      }
    }, [
      accessToken,
      avatarUrl,
      bannerUrl,
      enableMarketTrustedClient,
      form,
      githubConnect.profile,
      twitterConnect.profile,
      onClose,
      onShowClaimResources,
      onSuccess,
      t,
    ]);

    const handleSubmit = useCallback(async () => {
      try {
        const { valid } = await form.validate();
        if (!valid) return;
        const values = form.getValues();
        const oldUserName = userProfile?.userName;

        // If userName changed and it's not first-time setup, show confirmation
        if (!isFirstTimeSetup && oldUserName && values.userName !== oldUserName) {
          confirmModal({
            cancelText: t('profileSetup.confirmChangeUserId.cancel'),
            content: t('profileSetup.confirmChangeUserId.description', {
              newId: values.userName,
              oldId: oldUserName,
            }),
            okButtonProps: { danger: true },
            okText: t('profileSetup.confirmChangeUserId.confirm'),
            title: t('profileSetup.confirmChangeUserId.title'),
            onOk: doSubmit,
          });
          return;
        }

        await doSubmit();
      } catch {
        // validateFields failed, form will show errors
      }
    }, [doSubmit, form, isFirstTimeSetup, t, userProfile?.userName]);

    const handleCancel = useCallback(() => {
      if (!isFirstTimeSetup) {
        onClose();
      }
    }, [isFirstTimeSetup, onClose]);

    return (
      <ImperativeModal
        centered
        cancelButtonProps={isFirstTimeSetup ? { style: { display: 'none' } } : undefined}
        cancelText={t('profileSetup.cancel')}
        closable={!isFirstTimeSetup}
        confirmLoading={loading}
        keyboard={!isFirstTimeSetup}
        maskClosable={!isFirstTimeSetup}
        okText={isFirstTimeSetup ? t('profileSetup.getStarted') : t('profileSetup.save')}
        open={open}
        width={640}
        title={
          <Flexbox gap={4}>
            <Text strong fontSize={16} lineHeight={1.4}>
              {isFirstTimeSetup ? t('profileSetup.titleFirstTime') : t('profileSetup.titleEdit')}
            </Text>
            <Text fontSize={13} lineHeight={1.4} type="secondary">
              {isFirstTimeSetup
                ? t('profileSetup.descriptionFirstTime')
                : t('profileSetup.descriptionEdit')}
            </Text>
          </Flexbox>
        }
        onCancel={handleCancel}
        onOk={handleSubmit}
      >
        <Form form={form} gap={0} layout="vertical">
          <Flexbox horizontal gap={24}>
            <Flexbox flex={1}>
              <Form.Field
                label={t('profileSetup.fields.displayName.label')}
                name="displayName"
                required={t('profileSetup.fields.displayName.required')}
                validate={(value?: string) =>
                  value && value.length > 50
                    ? t('profileSetup.fields.displayName.maxLength')
                    : undefined
                }
              >
                <Input
                  maxLength={50}
                  placeholder={t('profileSetup.fields.displayName.placeholder')}
                  suffix={`${displayName?.length ?? 0} / 50`}
                />
              </Form.Field>
              <Form.Field
                name="userName"
                required={t('profileSetup.fields.userName.required')}
                label={
                  <Flexbox horizontal align="center" gap={4}>
                    {t('profileSetup.fields.userName.label')}
                    <Tooltip title={t('profileSetup.fields.userName.tooltip')}>
                      <CircleHelp size="1em" style={{ cursor: 'help', opacity: 0.5 }} />
                    </Tooltip>
                  </Flexbox>
                }
                validate={(value?: string) => {
                  if (!value) return;
                  if (!/^[\w-]+$/.test(value)) return t('profileSetup.fields.userName.pattern');
                  if (value.length > 32) return t('profileSetup.fields.userName.maxLength');
                  if (value.length < 3) return t('profileSetup.fields.userName.minLength');
                }}
              >
                <Input
                  maxLength={32}
                  placeholder={t('profileSetup.fields.userName.placeholder')}
                  prefix="@"
                  suffix={`${userName?.length ?? 0} / 32`}
                />
              </Form.Field>
            </Flexbox>
            {/* Avatar Section */}
            <Form.Field>
              <Flexbox align="center" gap={6} style={{ maxWidth: 120 }}>
                <EmojiPicker
                  allowDelete={!!avatarUrl}
                  loading={avatarUploading}
                  locale={locale}
                  shape="square"
                  size={80}
                  value={avatarUrl || undefined}
                  allowUpload={{
                    enableEmoji: false,
                  }}
                  onChange={handleAvatarChange}
                  onDelete={handleAvatarDelete}
                  onUpload={handleAvatarUpload}
                />
                {avatarError && (
                  <Text style={{ color: cssVar.colorError, fontSize: 12, textAlign: 'center' }}>
                    {avatarError}
                  </Text>
                )}
              </Flexbox>
            </Form.Field>
          </Flexbox>
          <Form.Field
            label={t('profileSetup.fields.description.label')}
            name="description"
            validate={(value?: string) =>
              value && value.length > 200
                ? t('profileSetup.fields.description.maxLength')
                : undefined
            }
          >
            <TextArea
              showCount
              maxLength={200}
              placeholder={t('profileSetup.fields.description.placeholder')}
              rows={3}
            />
          </Form.Field>

          {/* Only show banner and social links in edit mode, not first-time setup */}
          {!isFirstTimeSetup && (
            <>
              {/* Banner Upload Section */}
              <Form.Field
                label={
                  <Flexbox horizontal align="center" gap={4}>
                    {t('profileSetup.fields.bannerUrl.label')}
                    <Tooltip title={t('profileSetup.fields.bannerUrl.tooltip')}>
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
                        height: 120,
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
                              ? t('profileSetup.fields.bannerUrl.uploading')
                              : t('profileSetup.fields.bannerUrl.clickToUpload')}
                          </Text>
                        </Flexbox>
                      </Center>
                    </div>
                  </Upload>
                  {bannerError && (
                    <InlineErrorText detail={bannerError.detail}>
                      {bannerError.summary}
                    </InlineErrorText>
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
                          handleBannerDelete();
                        }}
                      >
                        <Flexbox horizontal align="center" gap={4}>
                          <Trash2 size="1em" />
                          {t('profileSetup.fields.bannerUrl.remove')}
                        </Flexbox>
                      </Text>
                    </Flexbox>
                  )}
                </Flexbox>
              </Form.Field>

              <Text style={{ display: 'block', marginBottom: 12 }} type="secondary">
                {t('profileSetup.socialLinks.title')}
              </Text>

              {/* GitHub OAuth Connect Button */}
              <Flexbox gap={12} style={{ marginBottom: 16 }}>
                <SocialConnectButton
                  disabled={isLoadingSocialProfiles}
                  isConnecting={githubConnect.isConnecting}
                  isDisconnecting={githubConnect.isDisconnecting}
                  profile={githubConnect.profile}
                  provider="github"
                  onConnect={githubConnect.connect}
                  onDisconnect={githubConnect.disconnect}
                />

                {/* Twitter OAuth Connect Button */}
                <SocialConnectButton
                  disabled={isLoadingSocialProfiles}
                  isConnecting={twitterConnect.isConnecting}
                  isDisconnecting={twitterConnect.isDisconnecting}
                  profile={twitterConnect.profile}
                  provider="twitter"
                  onConnect={twitterConnect.connect}
                  onDisconnect={twitterConnect.disconnect}
                />
              </Flexbox>

              {/* Website - Manual Input */}
              <Form.Field
                name="website"
                validate={(value?: string) =>
                  value && !z.url().safeParse(value).success
                    ? t('profileSetup.fields.website.invalidUrl')
                    : undefined
                }
              >
                <Input
                  placeholder={t('profileSetup.fields.website.placeholder')}
                  prefix={
                    <Icon
                      color={cssVar.colorTextSecondary}
                      icon={Globe}
                      style={{ marginRight: 8 }}
                    />
                  }
                />
              </Form.Field>
            </>
          )}
          {submitError && (
            <InlineErrorText detail={submitError.detail}>{submitError.summary}</InlineErrorText>
          )}
        </Form>
      </ImperativeModal>
    );
  },
);

ProfileSetupModal.displayName = 'ProfileSetupModal';

export default ProfileSetupModal;
