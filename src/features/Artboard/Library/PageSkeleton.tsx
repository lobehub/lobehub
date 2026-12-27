'use client';

import { Flexbox } from '@lobehub/ui';

import BoardSkeleton from '../Board/Skeleton';
import { useLeaveArtboardPage } from './useLeaveArtboardPage';

/** An artboard's page while its code loads: the same skeleton the board shows for its data. */
const ArtboardPageSkeleton = () => {
  const leave = useLeaveArtboardPage();
  return (
    <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
      <BoardSkeleton onClose={leave} />
    </Flexbox>
  );
};

export default ArtboardPageSkeleton;
