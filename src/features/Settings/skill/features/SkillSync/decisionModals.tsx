'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Button, createModal, Flexbox, ModalFooter, Text, useModalContext } from '@lobehub/ui';
import { t } from 'i18next';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useElectronStore } from '@/store/electron';
import { desktopStateSelectors } from '@/store/electron/selectors';

import type { useSkillSyncActions } from './useSkillSync';

type Actions = ReturnType<typeof useSkillSyncActions>;

interface Choice {
  label: string;
  run: () => Promise<void> | void;
}

/** Equal choices: neither side is the default, because both hold someone's work. */
const ChoiceFooter = ({ choices }: { choices: Choice[] }) => {
  const { close } = useModalContext();
  const [running, setRunning] = useState<string>();

  return (
    <ModalFooter>
      {choices.map(({ label, run }) => (
        <Button
          disabled={!!running && running !== label}
          key={label}
          loading={running === label}
          onClick={async () => {
            setRunning(label);
            await run();
            close();
          }}
        >
          {label}
        </Button>
      ))}
    </ModalFooter>
  );
};

const openChoice = (title: string, body: ReactNode, choices: Choice[]) =>
  createModal({
    content: (
      <Flexbox gap={8} style={{ paddingBlock: 12, paddingInline: 16 }}>
        {body}
      </Flexbox>
    ),
    footer: <ChoiceFooter choices={choices} />,
    styles: { content: { padding: 0 } },
    title,
    width: 460,
  });

export const openConflictModal = (
  { dir, id, linkTarget, name }: SkillSyncEntry,
  { download, upload }: Actions,
) => {
  if (!dir || !id) return;
  openChoice(
    t('skillSync.conflict.title', { name, ns: 'setting' }),
    <>
      <Text>{t('skillSync.conflict.keepLocal', { ns: 'setting' })}</Text>
      <Text>
        {t(linkTarget ? 'skillSync.conflict.linked' : 'skillSync.conflict.keepCloud', {
          ns: 'setting',
        })}
      </Text>
    </>,
    [
      ...(linkTarget
        ? []
        : [
            {
              label: t('skillSync.conflict.cloud', { ns: 'setting' }),
              run: () => download({ force: true, ids: [id] }),
            },
          ]),
      {
        label: t('skillSync.conflict.local', { ns: 'setting' }),
        run: () => upload({ dirs: [dir], force: true }),
      },
    ],
  );
};

const DuplicateBody = ({ actions, entry }: { actions: Actions; entry: SkillSyncEntry }) => {
  const { t } = useTranslation('setting');
  const { close } = useModalContext();
  const [running, setRunning] = useState<string>();
  const home = useElectronStore(desktopStateSelectors.userHomePath);

  return (
    <>
      <Text>{t('skillSync.duplicate.desc')}</Text>
      {entry.duplicates?.map((dir) => (
        <Flexbox horizontal align={'center'} gap={8} key={dir}>
          <Text code ellipsis={{ tooltip: dir }} style={{ flex: 1, minWidth: 0 }}>
            {home ? dir.replace(home, '~') : dir}
          </Text>
          <Button size={'small'} variant={'ghost'} onClick={() => actions.openFolder(dir)}>
            {t('skillSync.action.openFolder')}
          </Button>
          <Button
            disabled={!!running && running !== dir}
            loading={running === dir}
            size={'small'}
            onClick={async () => {
              setRunning(dir);
              await actions.upload({ dirs: [dir], force: !!entry.id });
              close();
            }}
          >
            {t('skillSync.duplicate.use')}
          </Button>
        </Flexbox>
      ))}
    </>
  );
};

export const openDuplicateModal = (entry: SkillSyncEntry, actions: Actions) =>
  createModal({
    content: (
      <Flexbox gap={12} style={{ paddingBlock: 12, paddingInline: 16 }}>
        <DuplicateBody actions={actions} entry={entry} />
      </Flexbox>
    ),
    footer: null,
    styles: { content: { padding: 0 } },
    title: t('skillSync.duplicate.title', { name: entry.name, ns: 'setting' }),
    width: 560,
  });

export const openCredentialsModal = (
  { credentialFiles = [], dir, name }: SkillSyncEntry,
  { openFolder, upload }: Actions,
) => {
  if (!dir) return;
  openChoice(
    t('skillSync.credentials.title', { name, ns: 'setting' }),
    <>
      <Text>{t('skillSync.credentials.desc', { ns: 'setting' })}</Text>
      {credentialFiles.map((file) => (
        <Text code key={file}>
          {file}
        </Text>
      ))}
    </>,
    [
      {
        label: t('skillSync.credentials.upload', { ns: 'setting' }),
        run: () => upload({ allowSecrets: true, dirs: [dir] }),
      },
      { label: t('skillSync.action.openFolder', { ns: 'setting' }), run: () => openFolder(dir) },
    ],
  );
};
