'use client';

import { createModal, type ModalInstance } from '@lobehub/ui';
import { t } from 'i18next';

import AgentIdentityContent from './Content';
import CreateAgentIdentityContent, { type CreateAgentIdentityContentProps } from './CreateContent';

const MODAL_WIDTH = 'min(90%, 460px)';
const RUNTIME_MODAL_WIDTH = 'min(90%, 520px)';

/** Open the identity form (name / role / description / slug) for a specific agent. */
export const createAgentIdentityModal = (agentId: string) =>
  createModal({
    content: <AgentIdentityContent agentId={agentId} />,
    footer: null,
    styles: { content: { padding: 0 } },
    title: t('settingAgent.identity.edit', { ns: 'setting' }),
    width: MODAL_WIDTH,
  });

export interface OpenCreateAgentIdentityModalOptions extends Omit<
  CreateAgentIdentityContentProps,
  'onModeChange'
> {
  /** Runs once the modal has been dismissed, for whatever reason. */
  onClosed?: () => void;
}

/** Open the create-agent form, including the choice of a third-party runtime. */
export const openCreateAgentIdentityModal = ({
  onClosed,
  ...contentProps
}: OpenCreateAgentIdentityModalOptions) => {
  const instance: ModalInstance = createModal({
    content: (
      <CreateAgentIdentityContent
        {...contentProps}
        onModeChange={(mode) => {
          instance.update(
            mode === 'runtime'
              ? {
                  title: t('settingAgent.identity.externalRuntime', { ns: 'setting' }),
                  width: RUNTIME_MODAL_WIDTH,
                }
              : {
                  title: t('newAgent', { ns: 'chat' }),
                  width: MODAL_WIDTH,
                },
          );
        }}
      />
    ),
    footer: null,
    // `onOpenChange` only fires for user dismissal; the in-content close goes
    // through `instance.close()`, which only `onOpenChangeComplete` observes.
    onOpenChangeComplete: (open) => {
      if (!open) onClosed?.();
    },
    styles: { content: { padding: 0 } },
    title: t('newAgent', { ns: 'chat' }),
    width: MODAL_WIDTH,
  });
  return instance;
};
