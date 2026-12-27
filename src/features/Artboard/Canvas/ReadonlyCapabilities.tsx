import { type ReactNode, useMemo } from 'react';

import { useBoard } from '../BoardContext';
import { boardFileUrl } from '../model';
import { type BoardCapabilities, BoardCapabilitiesProvider } from '../Viewport/capabilities';
import BoardFrame from './BoardFrame';

/** For previews: draws the frames and offers no picks. */
export const ReadonlyCapabilities = ({ children }: { children: ReactNode }) => {
  const { fileBaseUrl } = useBoard();
  const capabilities = useMemo<BoardCapabilities>(
    () => ({
      renderCanvas: (item) => {
        const src = boardFileUrl({ fileBaseUrl }, item);
        return src ? <BoardFrame src={src} title={item.title} /> : null;
      },
    }),
    [fileBaseUrl],
  );
  return <BoardCapabilitiesProvider value={capabilities}>{children}</BoardCapabilitiesProvider>;
};
