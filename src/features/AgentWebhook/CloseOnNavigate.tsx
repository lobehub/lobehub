'use client';

import { useModalContext } from '@lobehub/ui';
import { type ReactNode } from 'react';

import { followsLink } from './followsLink';

/**
 * Closes the modal it sits in when a link inside it is followed. These modals live in the global
 * ModalHost, so a Topic or Channel link would otherwise navigate underneath and stay covered.
 */
const CloseOnNavigate = ({ children }: { children: ReactNode }) => {
  const { close } = useModalContext();

  return (
    <div
      onClickCapture={(event) => {
        if (followsLink(event.target)) close();
      }}
    >
      {children}
    </div>
  );
};

export default CloseOnNavigate;
