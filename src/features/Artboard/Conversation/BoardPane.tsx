import { Button, Center, Icon, Text } from '@lobehub/ui';
import { Minimize2Icon } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import BoardView from '../Board';
import { ArtboardFullscreen } from '../Board/Fullscreen';
import { artboardActions, useArtboardStore } from '../store';
import { useArtboardFeature } from '../useArtboardFeature';

const exitFullscreen = () => artboardActions.setFullscreen(false);

const FullscreenPlaceholder = ({
  artboardId,
  onClose,
}: {
  artboardId: string;
  onClose?: () => void;
}) => {
  const { t } = useTranslation('project');
  useEffect(() => exitFullscreen, []);
  return (
    <Center flex={1} gap={12}>
      <Text type="secondary">{t('artboard.fullscreen.placeholder')}</Text>
      <Button icon={<Icon icon={Minimize2Icon} />} onClick={exitFullscreen}>
        {t('artboard.header.exitFullscreen')}
      </Button>
      <ArtboardFullscreen
        artboardId={artboardId}
        // Leaving a board that is gone exits the full window and closes its panel tab.
        leave={{
          kind: 'close',
          onLeave: () => {
            exitFullscreen();
            onClose?.();
          },
        }}
        onClose={exitFullscreen}
      />
    </Center>
  );
};

const BoardPane = ({ artboardId, onClose }: { artboardId: string; onClose?: () => void }) => {
  const { enabled } = useArtboardFeature();
  const fullscreen = useArtboardStore((s) => s.fullscreen && s.boardId === artboardId);
  if (!enabled) return null;
  if (fullscreen) return <FullscreenPlaceholder artboardId={artboardId} onClose={onClose} />;
  return (
    <BoardView
      artboardId={artboardId}
      leave={onClose ? { kind: 'close', onLeave: onClose } : undefined}
    />
  );
};

export default BoardPane;
