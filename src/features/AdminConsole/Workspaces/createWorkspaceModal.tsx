'use client';

import { Button, createModal, Flexbox, Input, type ModalInstance, Text } from '@lobehub/ui';
import { t } from 'i18next';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useCreateWorkspace } from './useCreateWorkspace';

interface CreateWorkspaceFormProps {
  /** Destroys the dialog that hosts this form once the new workspace exists. */
  onClose: () => void;
  /** Refreshes the list behind the dialog. Awaited before the dialog closes. */
  onCreated: () => Promise<unknown> | void;
}

const CreateWorkspaceForm = memo<CreateWorkspaceFormProps>(({ onClose, onCreated }) => {
  const { t: translate } = useTranslation('adminConsole');
  const { loading, name, setName, submit } = useCreateWorkspace({ onClose, onCreated });

  return (
    <Flexbox gap={12} padding={16}>
      <Text>{translate('workspaces.name')}</Text>
      <Input
        autoFocus
        disabled={loading}
        placeholder={translate('workspaces.namePlaceholder')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        // Enter is what a one-field form answers to; the button is the label.
        onPressEnter={() => {
          void submit();
        }}
      />
      <Button
        disabled={!name.trim()}
        loading={loading}
        type={'primary'}
        onClick={() => {
          void submit();
        }}
      >
        {translate('workspaces.createOk')}
      </Button>
    </Flexbox>
  );
});

CreateWorkspaceForm.displayName = 'AdminCreateWorkspaceForm';

interface OpenCreateWorkspaceModalParams {
  /** Refreshes the workspace list; the dialog waits for it before closing. */
  onCreated: () => Promise<unknown> | void;
}

/**
 * Opens the "new workspace" dialog.
 *
 * The instance is kept so the form can dismiss its own dialog: nothing else
 * knows when the create finished, and leaving the dialog up under a list that
 * already shows the new row is what read as "create did nothing". Dismissal goes
 * through `close()` — the same path the header ✕ and Esc take — so the dialog
 * animates out instead of vanishing mid-frame; the host destroys it once the
 * exit transition completes.
 */
export const openCreateWorkspaceModal = ({
  onCreated,
}: OpenCreateWorkspaceModalParams): ModalInstance => {
  const modal = createModal({
    content: <CreateWorkspaceForm onClose={() => modal.close()} onCreated={onCreated} />,
    footer: null,
    title: t('workspaces.createTitle', { ns: 'adminConsole' }),
  });

  return modal;
};
