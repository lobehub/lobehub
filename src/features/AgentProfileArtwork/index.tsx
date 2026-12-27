'use client';

import {
  AGENT_ARTWORK_STYLES,
  type AgentArtworkStyle,
  DEFAULT_AGENT_ARTWORK_STYLE,
} from '@lobechat/prompts';
import {
  ActionIcon,
  Button,
  Center,
  createStaticStyles,
  cssVar,
  cx,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Spin,
  Text,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { Check, ImageIcon, MoreHorizontal, Trash2, UploadIcon, WandSparkles } from 'lucide-react';
import { memo, useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { createAgentCharacterTab } from '@/components/AgentAvatar/pickerTab';
import EmojiPicker from '@/components/EmojiPicker';
import { ICON_SIZE } from '@/const/iconSize';
import {
  openAgentArtworkStudio,
  styleReferencesForArtworkStyle,
} from '@/features/AgentArtworkStudio';
import { useTransparentArtwork } from '@/features/AgentArtworkStudio/useTransparentArtwork';
import { createAgentPersonaTab } from '@/features/ChiefAgent/PersonaTab';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { resolveArtworkReferenceSource } from '@/services/artworkGeneration';
import { useAgentStore } from '@/store/agent';
import { agentArtworkSelectors } from '@/store/agent/selectors';
import { useAiInfraStore } from '@/store/aiInfra';
import { aiProviderSelectors } from '@/store/aiInfra/selectors';
import { useFileStore } from '@/store/file';
import { densityVars } from '@/styles/densityVars';

import { avatarRemountKey, openFilePicker, resolveAgentBackground } from './utils';

const MAX_ARTWORK_SIZE = 1024 * 1024;

const styles = createStaticStyles(({ css }) => ({
  avatar: css`
    position: absolute;
    z-index: 4;
    inset-block-end: 0;
    inset-inline-start: 24px;

    border: 4px solid ${cssVar.colorBgContainer};
    border-radius: calc(${cssVar.borderRadiusLG} + 4px);

    background: ${cssVar.colorBgContainer};
  `,
  avatarGenerating: css`
    pointer-events: none;

    position: absolute;
    z-index: 3;
    inset: 4px;

    border-radius: ${cssVar.borderRadiusLG};

    background: color-mix(in srgb, ${cssVar.colorBgContainer} 82%, transparent);
    backdrop-filter: blur(8px);
  `,
  background: css`
    position: relative;

    overflow: hidden;

    /* The cover bleeds flush to the pane edges, so rounded corners would leave
       bare notches in the two narrow strips where it meets them. */
    width: calc(100% + 32px);
    height: 160px;
    margin-inline: -16px;

    background: transparent;
    background-position: center;
    background-size: cover;

    transition: height ${cssVar.motionDurationMid};
  `,
  /* Full width at the top of a printed card, whose text column may be narrower than it. */
  cardBackground: css`
    width: 100%;
    height: 200px;
    margin-inline: 0;
  `,
  cardEmptyBackground: css`
    height: 120px;
    background-color: rgb(34 38 42 / 5%);
  `,
  /* The page's own buttons lie over the top of the cover. */
  cardBackgroundActions: css`
    inset-block: auto 12px;
  `,
  /* The paper is pale in every theme. */
  cardEmptyActions: css`
    --lobe-color-bg-container: rgb(255 255 255 / 60%);
    --lobe-color-border: rgb(34 38 42 / 18%);
    --lobe-color-text: #22262a;
    --lobe-color-text-secondary: #4d5a5c;

    opacity: 1;
  `,
  cardScrim: css`
    background: linear-gradient(to bottom, rgb(0 0 0 / 32%), transparent 40%);
  `,
  backgroundActions: css`
    position: absolute;
    z-index: 2;
    inset-block-start: 12px;
    inset-inline-end: 12px;

    padding: 2px;
    border-radius: ${cssVar.borderRadius};

    /* Any picture may lie behind them. */
    opacity: 0;
    background: ${cssVar.colorBgElevated};

    transition: opacity ${cssVar.motionDurationFast};

    .agent-background:hover &,
    .agent-background:focus-within & {
      opacity: 1;
    }
  `,
  compactBackground: css`
    height: 80px;
  `,
  emptyBackgroundActions: css`
    position: absolute;
    inset: 0;
    opacity: 0;
    transition: opacity ${cssVar.motionDurationFast};

    .agent-background:hover &,
    .agent-background:focus-within & {
      opacity: 1;
    }
  `,
  emptyBackgroundHint: css`
    color: ${cssVar.colorTextSecondary};
  `,
  generationFeedback: css`
    position: absolute;
    z-index: 3;
    inset: 0;

    padding: ${densityVars.cardPadding};

    color: ${cssVar.colorText};

    background: color-mix(in srgb, ${cssVar.colorBgContainer} 88%, transparent);
    backdrop-filter: blur(12px);
  `,
  generationHint: css`
    font-size: 13px;
    color: ${cssVar.colorTextSecondary};
    text-align: center;
  `,
  generationActions: css`
    margin-block-start: 4px;
  `,
  generationTitle: css`
    font-weight: 500;
  `,
  generatedPreview: css`
    position: relative;

    overflow: hidden;

    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorFillQuaternary};
  `,
  studioBadge: css`
    position: absolute;
    z-index: 5;
    inset-block-end: -6px;
    inset-inline-end: -6px;

    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadius};

    opacity: 0;
    background: ${cssVar.colorBgElevated};
    box-shadow: ${cssVar.boxShadowTertiary};

    transition: opacity ${cssVar.motionDurationFast};

    .agent-avatar-entry:hover &,
    .agent-avatar-entry:focus-within & {
      opacity: 1;
    }
  `,
  visuallyHiddenInput: css`
    pointer-events: none;

    position: fixed;

    overflow: hidden;

    width: 1px;
    height: 1px;

    opacity: 0;
  `,
  scrim: css`
    position: absolute;
    inset: 0;
    background: linear-gradient(to bottom, transparent 45%, rgb(0 0 0 / 16%));
  `,
}));

interface AgentProfileArtworkProps {
  agentId: string;
  avatar?: string | null;
  background?: string | null;
  canEdit: boolean;
  /** The colour of the printed card it opens; without one it is part of the page. */
  cardColor?: string;
  /** The look generated artwork starts with. */
  defaultStyle?: AgentArtworkStyle;
  description?: string | null;
  /** How far in the avatar stands, to line up with the text below it. */
  inset?: string;
  locale: string;
  name?: string | null;
  onAvatarChange: (avatar: string | null) => void;
  onBackgroundChange: (background: string | null) => void;
  storedAvatar?: string | null;
  systemRole?: string | null;
  title?: string | null;
}

export const AgentProfileArtwork = memo<AgentProfileArtworkProps>(
  ({
    avatar,
    agentId,
    background,
    canEdit,
    cardColor,
    defaultStyle = DEFAULT_AGENT_ARTWORK_STYLE,
    description,
    inset,
    locale,
    name,
    storedAvatar,
    systemRole,
    title,
    onAvatarChange,
    onBackgroundChange,
  }) => {
    const { t } = useTranslation('setting');
    const appOrigin = useAppOrigin();
    const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);
    const { toTransparentAvatar } = useTransparentArtwork();
    const canGenerate = useAiInfraStore(
      (state) => aiProviderSelectors.enabledImageModelList(state).length > 0,
    );
    const generateAgentArtwork = useAgentStore((s) => s.generateAgentArtwork);
    const cancelAgentArtworkGeneration = useAgentStore((s) => s.cancelAgentArtworkGeneration);
    const generation = useAgentStore(agentArtworkSelectors.generationByAgentId(agentId));
    const backgroundInputRef = useRef<HTMLInputElement>(null);
    const backgroundInputId = useId();
    const [backgroundUploading, setBackgroundUploading] = useState(false);
    const [artworkStyle, setArtworkStyle] = useState<AgentArtworkStyle>(defaultStyle);
    const generating = generation?.status === 'generating' ? generation.kind : null;
    const generationError = generation?.status === 'error' ? generation.kind : null;
    const backgroundGenerationActive = generation?.kind === 'background';
    const backgroundUrl = resolveAgentBackground(background);
    const isEmpty = !backgroundUrl && !backgroundGenerationActive;

    const openBackgroundFilePicker = useCallback(() => {
      const input = backgroundInputRef.current;
      if (!input) return;

      openFilePicker(input);
    }, []);

    // Avatar uploads moved into the studio; only the cover keeps an inline
    // upload path here.
    const upload = useCallback(
      async (file: File) => {
        if (!canEdit) return;
        if (file.size > MAX_ARTWORK_SIZE) {
          toast.error(t('settingAgent.artwork.sizeExceeded'));
          return;
        }

        setBackgroundUploading(true);
        try {
          const result = await uploadWithProgress({
            file,
            ref: { kind: 'agent', type: 'avatar' },
          });
          if (!result?.url) throw new Error('Upload returned no URL');
          // A cover that began generating during the upload would replace the user's own picture.
          const running = agentArtworkSelectors.generationByAgentId(agentId)(
            useAgentStore.getState(),
          );
          if (running?.kind === 'background')
            void cancelAgentArtworkGeneration(agentId).catch(console.error);
          onBackgroundChange(result.url);
        } catch (error) {
          console.error('Failed to upload agent artwork:', error);
          toast.error(t('settingAgent.artwork.uploadFailed'));
        } finally {
          setBackgroundUploading(false);
        }
      },
      [agentId, canEdit, cancelAgentArtworkGeneration, onBackgroundChange, t, uploadWithProgress],
    );

    const generateArtwork = useCallback(
      async (kind: 'avatar' | 'background', style: AgentArtworkStyle) => {
        if (!canEdit || !canGenerate) return;

        const avatarSource = resolveArtworkReferenceSource(storedAvatar, appOrigin);
        const backgroundSource = resolveArtworkReferenceSource(background, appOrigin);

        try {
          await generateAgentArtwork({
            avatarIdentity: avatarSource.text,
            backgroundIdentity: backgroundSource.text,
            description,
            finalize: kind === 'avatar' ? toTransparentAvatar : undefined,
            id: agentId,
            kind,
            name,
            referenceImageUrl:
              kind === 'background' ? avatarSource.imageUrl : backgroundSource.imageUrl,
            style,
            // A cover belongs to its avatar; the samples of a style would take the avatar's place.
            styleReferenceImageUrls:
              kind === 'background' && avatarSource.imageUrl
                ? undefined
                : styleReferencesForArtworkStyle(style, appOrigin),
            systemRole,
            title,
          });
        } catch {
          // The Agent store owns the persistent error state rendered below.
        }
      },
      [
        agentId,
        appOrigin,
        background,
        canEdit,
        canGenerate,
        description,
        generateAgentArtwork,
        name,
        storedAvatar,
        systemRole,
        title,
        toTransparentAvatar,
      ],
    );

    // The generate buttons fire directly with the remembered style; the style
    // menu lives behind a separate "…" trigger beside them. Picking a style
    // there also generates, and the pick is remembered for both artwork kinds
    // so avatar and cover stay one system.
    const buildStyleItems = useCallback(
      (kind: 'avatar' | 'background'): DropdownItem[] =>
        AGENT_ARTWORK_STYLES.map((style) => ({
          icon: style === artworkStyle ? Check : undefined,
          key: style,
          label: t(`artworkStudio.style.${style}`),
          onClick: () => {
            setArtworkStyle(style);
            void generateArtwork(kind, style);
          },
        })),
      [artworkStyle, generateArtwork, t],
    );

    // On the existing-cover hover bar every artwork action folds into the one
    // "…" menu: regenerate, the style presets, and remove.
    const buildBackgroundMenuItems = useCallback((): DropdownItem[] => {
      const items: DropdownItem[] = [];

      if (canGenerate) {
        items.push(
          {
            icon: WandSparkles,
            key: 'generate',
            label: t('settingAgent.artwork.background.generate'),
            onClick: () => void generateArtwork('background', artworkStyle),
          },
          {
            children: buildStyleItems('background'),
            key: 'styles',
            label: t('settingAgent.artwork.styleMenu'),
            type: 'group',
          },
        );
      }

      if (backgroundUrl) {
        if (items.length > 0) items.push({ type: 'divider' });
        items.push({
          danger: true,
          icon: Trash2,
          key: 'remove',
          label: t('settingAgent.artwork.background.remove'),
          onClick: () => onBackgroundChange(null),
        });
      }

      return items;
    }, [
      artworkStyle,
      backgroundUrl,
      buildStyleItems,
      canGenerate,
      generateArtwork,
      onBackgroundChange,
      t,
    ]);

    return (
      <div style={{ paddingBlockEnd: 36, position: 'relative' }}>
        <div
          style={{ backgroundImage: backgroundUrl ? `url(${backgroundUrl})` : undefined }}
          className={cx(
            'agent-background',
            styles.background,
            cardColor && styles.cardBackground,
            isEmpty && (cardColor ? styles.cardEmptyBackground : styles.compactBackground),
          )}
        >
          {backgroundUrl ? (
            <div className={cx(styles.scrim, cardColor && styles.cardScrim)} />
          ) : null}
          {generating === 'background' ? (
            <Center className={styles.generationFeedback}>
              <Flexbox align={'center'} gap={10}>
                <Spin size="large" variant="network" />
                <Flexbox align={'center'} gap={4}>
                  <Text className={styles.generationTitle}>
                    {t('settingAgent.artwork.background.generating')}
                  </Text>
                  <Text className={styles.generationHint}>
                    {t('settingAgent.artwork.generatingHint')}
                  </Text>
                  <Button
                    className={styles.generationActions}
                    size={'small'}
                    variant={'secondary'}
                    onClick={() => void cancelAgentArtworkGeneration(agentId)}
                  >
                    {t('settingAgent.artwork.cancel')}
                  </Button>
                </Flexbox>
              </Flexbox>
            </Center>
          ) : generationError === 'background' ? (
            <Center className={styles.generationFeedback}>
              <Flexbox align={'center'} gap={10}>
                <Text>{t('settingAgent.artwork.generateFailed')}</Text>
                <Button
                  icon={WandSparkles}
                  size={'small'}
                  onClick={() => void generateArtwork('background', artworkStyle)}
                >
                  {t('settingAgent.artwork.retry')}
                </Button>
              </Flexbox>
            </Center>
          ) : null}
          {isEmpty && canEdit ? (
            <Center
              className={cx(styles.emptyBackgroundActions, cardColor && styles.cardEmptyActions)}
            >
              <Flexbox align={'center'} gap={8}>
                <Text className={styles.emptyBackgroundHint}>
                  {t('settingAgent.artwork.background.emptyHint')}
                </Text>
                <Flexbox horizontal gap={8}>
                  <Button
                    icon={UploadIcon}
                    loading={backgroundUploading}
                    size={'small'}
                    onClick={openBackgroundFilePicker}
                  >
                    {t('settingAgent.artwork.background.upload')}
                  </Button>
                  {canGenerate ? (
                    <>
                      <Button
                        icon={WandSparkles}
                        loading={generating === 'background'}
                        size={'small'}
                        onClick={() => void generateArtwork('background', artworkStyle)}
                      >
                        {t('settingAgent.artwork.background.generate')}
                      </Button>
                      <DropdownMenu items={() => buildStyleItems('background')}>
                        <Button
                          aria-label={t('settingAgent.artwork.styleMenu')}
                          icon={MoreHorizontal}
                          size={'small'}
                        />
                      </DropdownMenu>
                    </>
                  ) : null}
                </Flexbox>
              </Flexbox>
            </Center>
          ) : null}
          {canEdit && !backgroundGenerationActive ? (
            <Flexbox
              horizontal
              className={cx(styles.backgroundActions, cardColor && styles.cardBackgroundActions)}
              gap={2}
              style={{ display: backgroundUrl ? undefined : 'none' }}
            >
              <Tooltip title={t('settingAgent.artwork.background.upload')}>
                <ActionIcon
                  icon={UploadIcon}
                  loading={backgroundUploading}
                  onClick={openBackgroundFilePicker}
                />
              </Tooltip>
              <Tooltip title={t('more', { ns: 'common' })}>
                <DropdownMenu items={() => buildBackgroundMenuItems()}>
                  <ActionIcon icon={MoreHorizontal} loading={generating === 'background'} />
                </DropdownMenu>
              </Tooltip>
            </Flexbox>
          ) : null}
        </div>
        <div
          className={cx('agent-avatar-entry', styles.avatar)}
          style={{ background: cardColor, borderColor: cardColor, insetInlineStart: inset }}
        >
          {/* Uploading an image lives in the studio, so the picker keeps the
              character tab (first, and where it opens), emoji and the studio
              launcher tab. */}
          {/* Not keyed by the avatar: a remount would close the popup on every
              character pick. The trigger's AgentAvatar resets a broken image
              itself when the url changes. */}
          <EmojiPicker
            allowModelAvatar
            allowDelete={canEdit && !!avatar}
            locale={locale}
            open={canEdit ? undefined : false}
            popupClassName="agent-avatar-artwork-picker"
            popupProps={{ placement: 'bottomLeft' }}
            shape={'square'}
            size={72}
            value={avatar || undefined}
            // Without an avatar of its own the trigger shows the agent's generated
            // character, the same one every other agent avatar draws.
            customRender={() => (
              <AgentAvatar
                agentId={agentId}
                avatar={avatar}
                className={'lobe-emoji-picker-avatar'}
                name={name || title}
                size={72}
              />
            )}
            customTabs={[
              createAgentCharacterTab(agentId),
              createAgentPersonaTab(t('settingAgent.avatar.persona', { ns: 'setting' })),
              {
                label: (
                  <Tooltip title={t('settingAgent.artwork.avatar.image')}>
                    <Icon icon={ImageIcon} size={{ size: ICON_SIZE.xl, strokeWidth: 2.5 }} />
                  </Tooltip>
                ),
                render: () => (
                  <Flexbox gap={16} padding={20} width={348}>
                    <Center className={styles.generatedPreview} height={156}>
                      <AgentAvatar
                        agentId={agentId}
                        avatar={avatar}
                        key={avatarRemountKey(avatar)}
                        name={name || title}
                        size={112}
                      />
                    </Center>
                    <Button
                      icon={WandSparkles}
                      variant={'primary'}
                      onClick={() => openAgentArtworkStudio(agentId)}
                    >
                      {t('settingAgent.artwork.studio.openAction')}
                    </Button>
                  </Flexbox>
                ),
                value: 'generate',
              },
            ]}
            onChange={(value) => onAvatarChange(value)}
            onDelete={() => onAvatarChange(null)}
          />
          {generating === 'avatar' ? (
            <Center className={styles.avatarGenerating}>
              <Spin size="middle" variant="network" />
            </Center>
          ) : null}
          {/* Hover-revealed corner badge as the direct studio entry. */}
          {canEdit ? (
            <Tooltip title={t('settingAgent.artwork.studio.open')}>
              <ActionIcon
                className={styles.studioBadge}
                icon={WandSparkles}
                size={'small'}
                onClick={() => openAgentArtworkStudio(agentId)}
              />
            </Tooltip>
          ) : null}
        </div>
        <input
          accept="image/*"
          aria-label={t('settingAgent.artwork.background.upload')}
          className={styles.visuallyHiddenInput}
          id={backgroundInputId}
          ref={backgroundInputRef}
          tabIndex={-1}
          type="file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload(file);
          }}
        />
      </div>
    );
  },
);

AgentProfileArtwork.displayName = 'AgentProfileArtwork';

export { resolveAgentBackground } from './utils';
