import {
  AGENT_ARTWORK_STYLES,
  type AgentArtworkStyle,
  isAgentAvatarStyle,
} from '@lobechat/prompts';
import { Button, ChipSelect, Flexbox, Input, Popover, Text } from '@lobehub/ui';
import { WandSparkles } from 'lucide-react';
import type { ReactElement } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

const DIRECTION_MAX_LENGTH = 200;

export interface CoverRequest {
  /** What to paint, in the user's words; empty leaves it to the character card. */
  direction: string;
  style: AgentArtworkStyle;
}

interface CoverGeneratorProps {
  /** The style the character is drawn in. */
  cardStyle: AgentArtworkStyle;
  /** The button that opens it. */
  children: ReactElement;
  /** A cover is there already, and stays until the new one is done. */
  hasCover: boolean;
  onChange: (request: CoverRequest) => void;
  onGenerate: (request: CoverRequest) => void;
  onOpenChange?: (open: boolean) => void;
  request: CoverRequest;
}

/** Picks the look and the place of a cover. Nothing is drawn before the button is pressed. */
export const CoverGenerator = memo<CoverGeneratorProps>(
  ({ cardStyle, children, hasCover, onChange, onGenerate, onOpenChange, request }) => {
    const { t } = useTranslation('setting');
    const [open, setOpen] = useState(false);
    const changeOpen = (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    };
    const generate = () => {
      changeOpen(false);
      onGenerate(request);
    };
    // A character may be drawn in a style that is not offered for covers on its own.
    const styles = isAgentAvatarStyle(cardStyle)
      ? [cardStyle, ...AGENT_ARTWORK_STYLES]
      : AGENT_ARTWORK_STYLES;

    return (
      <Popover
        open={open}
        placement={'bottomRight'}
        trigger={'click'}
        content={
          <Flexbox gap={16} style={{ maxWidth: '100%' }} width={320}>
            <ChipSelect
              label={t('settingAgent.artwork.styleMenu')}
              showCount={false}
              value={[request.style]}
              options={styles.map((style) => ({
                label: t(`artworkStudio.style.${style}`),
                value: style,
              }))}
              // One look at a time, and there is always one.
              onChange={(values) => {
                const style = styles.find(
                  (item) => item !== request.style && values.includes(item),
                );
                if (style) onChange({ ...request, style });
              }}
            />
            <Flexbox gap={8}>
              <Text>{t('settingAgent.artwork.background.place')}</Text>
              <Input
                aria-label={t('settingAgent.artwork.background.place')}
                maxLength={DIRECTION_MAX_LENGTH}
                placeholder={t('settingAgent.artwork.background.placePlaceholder')}
                value={request.direction}
                onChange={(event) => onChange({ ...request, direction: event.target.value })}
                onKeyDown={(event) => {
                  // Enter also confirms the words an input method suggests.
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) generate();
                }}
              />
            </Flexbox>
            <Flexbox gap={8}>
              <Button block icon={WandSparkles} type={'primary'} onClick={generate}>
                {t(
                  hasCover
                    ? 'settingAgent.artwork.background.regenerate'
                    : 'settingAgent.artwork.background.generate',
                )}
              </Button>
              <Text fontSize={12} type={'secondary'}>
                {t(
                  hasCover
                    ? 'settingAgent.artwork.background.regenerateHint'
                    : 'settingAgent.artwork.background.generateHint',
                )}
              </Text>
            </Flexbox>
          </Flexbox>
        }
        onOpenChange={changeOpen}
      >
        {children}
      </Popover>
    );
  },
);

CoverGenerator.displayName = 'CoverGenerator';
