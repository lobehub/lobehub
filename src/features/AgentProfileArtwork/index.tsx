'use client';

import type { AgentArtworkStyle } from '@lobechat/prompts';
import { ActionIcon, Button, Center, Flexbox, Icon, Spin, Text, toast, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ImageIcon, Trash2, UploadIcon, WandSparkles } from 'lucide-react';
import { memo, type ReactElement, useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { createAgentCharacterTab } from '@/components/AgentAvatar/pickerTab';
import EmojiPicker from '@/components/EmojiPicker';
import { ICON_SIZE } from '@/const/iconSize';
import {
  openAgentArtworkStudio,
  styleReferencesForArtworkStyle,
} from '@/features/AgentArtworkStudio';
import { createAgentPersonaTab } from '@/features/ChiefAgent/PersonaTab';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { resolveArtworkReferenceSource } from '@/services/artworkGeneration';
import { useAgentStore } from '@/store/agent';
import { agentArtworkSelectors, agentSelectors } from '@/store/agent/selectors';
import { useAiInfraStore } from '@/store/aiInfra';
import { aiProviderSelectors } from '@/store/aiInfra/selectors';
import { useFileStore } from '@/store/file';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { type CoverCharacter, CoverGenerator, type CoverRequest } from './CoverGenerator';
import { CHARACTER_STYLE } from './coverStyles';
import { artworkAvatarMarker, artworkBackgroundMarker } from './markers.stylex';
import { avatarRemountKey, openFilePicker, resolveAgentBackground } from './utils';

const MAX_ARTWORK_SIZE = 1024 * 1024;
/** Long enough to look at the new cover before deciding. */
const RESTORE_DURATION = 15_000;
/** For an agent with neither a picture nor a preset to follow. */
const FALLBACK_COVER_STYLE: AgentArtworkStyle = 'anime';

const styles = stylex.create({
  avatar: {
    position: 'absolute',
    zIndex: 4,
    insetBlockEnd: 0,
    insetInlineStart: '24px',

    borderWidth: '4px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBgContainer,
    borderRadius: `calc(${cssVar.borderRadiusLG} + 4px)`,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  avatarGenerating: {
    pointerEvents: 'none',

    position: 'absolute',
    zIndex: 3,
    inset: '4px',

    borderRadius: cssVar.borderRadiusLG,

    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 82%, transparent)`,
    backgroundImage: 'none',
    backdropFilter: 'blur(8px)',
  },
  background: {
    position: 'relative',

    overflow: 'hidden',

    /* The cover bleeds flush to the pane edges, so rounded corners would leave
       bare notches in the two narrow strips where it meets them. */
    width: 'calc(100% + 32px)',
    height: '160px',
    marginInline: '-16px',

    backgroundColor: 'transparent',
    backgroundImage: 'none',
    backgroundPosition: 'center',
    backgroundSize: 'cover',

    transition: `height ${cssVar.motionDurationMid}`,
  },
  /* Full width at the top of a printed card, whose text column may be narrower than it. */
  cardBackground: {
    width: '100%',
    height: '200px',
    marginInline: 0,
  },
  cardEmptyBackground: {
    height: '120px',
    backgroundColor: 'rgb(34 38 42 / 5%)',
  },
  /* The page's own buttons lie over the top of the cover. */
  cardBackgroundActions: {
    insetBlockStart: 'auto',
    insetBlockEnd: '12px',
  },
  /* The paper is pale in every theme. */
  cardEmptyActions: {
    '--lobe-color-bg-container': 'rgb(255 255 255 / 60%)',
    '--lobe-color-border': 'rgb(34 38 42 / 18%)',
    '--lobe-color-text': '#22262a',
    '--lobe-color-text-secondary': '#4d5a5c',

    'opacity': 1,
  },
  cardScrim: {
    backgroundImage: 'linear-gradient(to bottom, rgb(0 0 0 / 32%), transparent 40%)',
  },
  backgroundActions: {
    position: 'absolute',
    zIndex: 2,
    insetBlockStart: '12px',
    insetInlineEnd: '12px',

    padding: '2px',
    borderRadius: cssVar.borderRadius,

    /* Any picture may lie behind them. */
    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', artworkBackgroundMarker)]: 1,
      [stylex.when.ancestor(':focus-within', artworkBackgroundMarker)]: 1,
    },
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',

    transition: `opacity ${cssVar.motionDurationFast}`,
  },
  compactBackground: {
    height: '80px',
  },
  emptyBackgroundActions: {
    position: 'absolute',
    inset: 0,
    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', artworkBackgroundMarker)]: 1,
      [stylex.when.ancestor(':focus-within', artworkBackgroundMarker)]: 1,
    },
    transition: `opacity ${cssVar.motionDurationFast}`,
  },
  emptyBackgroundHint: {
    color: cssVar.colorTextSecondary,
  },
  generationFeedback: {
    position: 'absolute',
    zIndex: 3,
    inset: 0,

    padding: densityTokens['--lobe-density-card-padding'],

    color: cssVar.colorText,

    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 88%, transparent)`,
    backgroundImage: 'none',
    backdropFilter: 'blur(12px)',
  },
  generationHint: {
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
    textAlign: 'center',
  },
  generationActions: {
    marginBlockStart: '4px',
  },
  generationTitle: {
    fontWeight: 500,
  },
  generatedPreview: {
    position: 'relative',

    overflow: 'hidden',

    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,

    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  /* Shown while the cover generator it opened is open. */
  revealed: {
    opacity: 1,
  },
  studioBadge: {
    position: 'absolute',
    zIndex: 5,
    insetBlockEnd: '-6px',
    insetInlineEnd: '-6px',

    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,

    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', artworkAvatarMarker)]: 1,
      [stylex.when.ancestor(':focus-within', artworkAvatarMarker)]: 1,
    },
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,

    transition: `opacity ${cssVar.motionDurationFast}`,
  },
  visuallyHiddenInput: {
    pointerEvents: 'none',

    position: 'fixed',

    overflow: 'hidden',

    width: '1px',
    height: '1px',

    opacity: 0,
  },
  scrim: {
    position: 'absolute',
    inset: 0,
    backgroundImage: 'linear-gradient(to bottom, transparent 45%, rgb(0 0 0 / 16%))',
  },
});

interface AgentProfileArtworkProps {
  agentId: string;
  avatar?: string | null;
  background?: string | null;
  canEdit: boolean;
  /** The colour of the printed card it opens; without one it is part of the page. */
  cardColor?: string;
  /** The preset the character was drawn with, when it is known. */
  characterStyle?: AgentArtworkStyle;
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
    characterStyle,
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
    const canGenerate = useAiInfraStore(
      (state) => aiProviderSelectors.enabledImageModelList(state).length > 0,
    );
    const generateAgentArtwork = useAgentStore((s) => s.generateAgentArtwork);
    const cancelAgentArtworkGeneration = useAgentStore((s) => s.cancelAgentArtworkGeneration);
    const generation = useAgentStore(agentArtworkSelectors.generationByAgentId(agentId));
    const backgroundInputRef = useRef<HTMLInputElement>(null);
    const backgroundInputId = useId();
    const [backgroundUploading, setBackgroundUploading] = useState(false);
    const characterSheet = useAgentStore(
      (s) => agentSelectors.getAgentProfileById(agentId)(s)?.characterSheet,
    );
    const [picked, setPicked] = useState<Partial<CoverRequest>>({});
    const [generatorOpen, setGeneratorOpen] = useState(false);
    const avatarSource = resolveArtworkReferenceSource(storedAvatar, appOrigin);
    const characterImage =
      avatarSource.imageUrl ?? resolveArtworkReferenceSource(characterSheet, appOrigin).imageUrl;
    const character: CoverCharacter | undefined =
      characterStyle || characterImage
        ? { hasCard: !!characterSheet, image: characterImage, style: characterStyle }
        : undefined;
    const coverRequest: CoverRequest = {
      direction: picked.direction ?? '',
      style: picked.style ?? (character ? CHARACTER_STYLE : FALLBACK_COVER_STYLE),
    };
    const generating = generation?.status === 'generating' ? generation.kind : null;
    const generationError = generation?.status === 'error' ? generation.kind : null;
    const backgroundGenerationActive = generation?.kind === 'background';
    const backgroundUrl = resolveAgentBackground(background);
    const isEmpty = !backgroundUrl && !backgroundGenerationActive;
    const isCard = !!cardColor;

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

    const generateCover = async ({ direction, style: pickedStyle }: CoverRequest) => {
      if (!canEdit || !canGenerate) return;

      const style =
        pickedStyle === CHARACTER_STYLE ? (characterStyle ?? FALLBACK_COVER_STYLE) : pickedStyle;

      try {
        const cover = await generateAgentArtwork({
          avatarIdentity: avatarSource.text,
          backgroundIdentity: resolveArtworkReferenceSource(background, appOrigin).text,
          description,
          direction,
          followReferenceStyle: pickedStyle === CHARACTER_STYLE && !characterStyle,
          id: agentId,
          kind: 'background',
          name,
          referenceImageUrl: characterImage,
          style,
          // A cover belongs to its character; the samples of a style would take the avatar's place.
          styleReferenceImageUrls: characterImage
            ? undefined
            : styleReferencesForArtworkStyle(style, appOrigin),
          systemRole,
          title,
        });
        if (cover && backgroundUrl)
          toast.success({
            actions: [
              {
                label: t('settingAgent.artwork.background.restore'),
                onClick: () => onBackgroundChange(backgroundUrl),
              },
            ],
            duration: RESTORE_DURATION,
            title: t('settingAgent.artwork.background.replaced'),
          });
      } catch {
        // The Agent store owns the persistent error state rendered below.
      }
    };

    const renderCoverGenerator = (trigger: ReactElement) => (
      <CoverGenerator
        character={character}
        hasCover={!!backgroundUrl}
        request={coverRequest}
        onChange={setPicked}
        onGenerate={(request) => void generateCover(request)}
        onOpenChange={setGeneratorOpen}
      >
        {trigger}
      </CoverGenerator>
    );

    return (
      <div style={{ paddingBlockEnd: 36, position: 'relative' }}>
        <div
          {...sx(
            artworkBackgroundMarker,
            styles.background,
            isCard && styles.cardBackground,
            isEmpty && (isCard ? styles.cardEmptyBackground : styles.compactBackground),
            { backgroundImage: backgroundUrl ? `url(${backgroundUrl})` : undefined },
          )}
        >
          {backgroundUrl ? (
            <div {...stylex.props(styles.scrim, isCard && styles.cardScrim)} />
          ) : null}
          {generating === 'background' ? (
            <Center className={stylex.props(styles.generationFeedback).className}>
              <Flexbox align={'center'} gap={10}>
                <Spin size="large" variant="network" />
                <Flexbox align={'center'} gap={4}>
                  <Text className={stylex.props(styles.generationTitle).className}>
                    {t('settingAgent.artwork.background.generating')}
                  </Text>
                  <Text className={stylex.props(styles.generationHint).className}>
                    {t('settingAgent.artwork.generatingHint')}
                  </Text>
                  <Button
                    className={stylex.props(styles.generationActions).className}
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
            <Center className={stylex.props(styles.generationFeedback).className}>
              <Flexbox align={'center'} gap={10}>
                <Text>{t('settingAgent.artwork.generateFailed')}</Text>
                <Flexbox horizontal gap={8}>
                  <Button
                    icon={WandSparkles}
                    size={'small'}
                    onClick={() => void generateCover(coverRequest)}
                  >
                    {t('settingAgent.artwork.retry')}
                  </Button>
                  {/* The message lies over the cover that is still there. */}
                  <Button
                    size={'small'}
                    variant={'ghost'}
                    onClick={() => void cancelAgentArtworkGeneration(agentId)}
                  >
                    {t(
                      backgroundUrl
                        ? 'settingAgent.artwork.background.keep'
                        : 'settingAgent.artwork.background.later',
                    )}
                  </Button>
                </Flexbox>
              </Flexbox>
            </Center>
          ) : null}
          {isEmpty && canEdit ? (
            <Center
              className={
                stylex.props(
                  styles.emptyBackgroundActions,
                  isCard && styles.cardEmptyActions,
                  generatorOpen && styles.revealed,
                ).className
              }
            >
              <Flexbox align={'center'} gap={8}>
                <Text className={stylex.props(styles.emptyBackgroundHint).className}>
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
                  {canGenerate
                    ? renderCoverGenerator(
                        <Button disabled={!!generating} icon={WandSparkles} size={'small'}>
                          {t('settingAgent.artwork.background.generate')}
                        </Button>,
                      )
                    : null}
                </Flexbox>
              </Flexbox>
            </Center>
          ) : null}
          {canEdit && !backgroundGenerationActive ? (
            <Flexbox
              horizontal
              align={'center'}
              gap={2}
              style={{ display: backgroundUrl ? undefined : 'none' }}
              className={
                stylex.props(
                  styles.backgroundActions,
                  isCard && styles.cardBackgroundActions,
                  generatorOpen && styles.revealed,
                ).className
              }
            >
              {canGenerate
                ? renderCoverGenerator(
                    <Button
                      disabled={!!generating}
                      icon={WandSparkles}
                      size={'small'}
                      variant={'ghost'}
                    >
                      {t('settingAgent.artwork.background.regenerate')}
                    </Button>,
                  )
                : null}
              <Tooltip title={t('settingAgent.artwork.background.upload')}>
                <ActionIcon
                  icon={UploadIcon}
                  loading={backgroundUploading}
                  onClick={openBackgroundFilePicker}
                />
              </Tooltip>
              <Tooltip title={t('settingAgent.artwork.background.remove')}>
                <ActionIcon icon={Trash2} onClick={() => onBackgroundChange(null)} />
              </Tooltip>
            </Flexbox>
          ) : null}
        </div>
        <div
          {...sx(artworkAvatarMarker, styles.avatar, {
            background: cardColor,
            borderColor: cardColor,
            insetInlineStart: inset,
          })}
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
                    <Center
                      className={stylex.props(styles.generatedPreview).className}
                      height={156}
                    >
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
            <Center className={stylex.props(styles.avatarGenerating).className}>
              <Spin size="middle" variant="network" />
            </Center>
          ) : null}
          {/* Hover-revealed corner badge as the direct studio entry. */}
          {canEdit ? (
            <Tooltip title={t('settingAgent.artwork.studio.open')}>
              <ActionIcon
                className={stylex.props(styles.studioBadge).className}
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
          {...stylex.props(styles.visuallyHiddenInput)}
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

export { resolveAgentBackground, resolveArtworkStyle } from './utils';
