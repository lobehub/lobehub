'use client';

import { type ErrorShape, type ImportFileUploadState } from '@lobechat/types';
import { ImportStage } from '@lobechat/types';
import { Button, Center, toast, Upload } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ImportIcon } from 'lucide-react';
import React, { memo, useCallback, useMemo, useState } from 'react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import DataStyleModal from '@/components/DataStyleModal';
import { importService } from '@/services/import';
import { useChatStore } from '@/store/chat';
import { useHomeStore } from '@/store/home';
import { type ImportPgDataStructure } from '@/types/export';

import { parseConfigFile } from './config';
import ImportError from './Error';
import { FileUploading } from './FileUploading';
import ImportPreviewModal from './ImportDetail';
import DataLoading from './Loading';
import SuccessResult from './SuccessResult';

export interface ImportResult {
  added: number;
  errors: number;
  skips: number;
  updated?: number;
}
export interface ImportResults {
  messages?: ImportResult;
  sessionGroups?: ImportResult;
  sessions?: ImportResult;
  topics?: ImportResult;
  type?: string;
}

const styles = stylex.create({
  children: {
    '::before': { content: "''", position: 'absolute', inset: '0', backgroundColor: 'transparent' },
  },
  wrapper: { fontSize: 'inherit' },
});

interface DataImporterProps {
  children?: ReactNode;
  onFinishImport?: () => void;
}

const DataImporter = memo<DataImporterProps>(({ children, onFinishImport }) => {
  const { t } = useTranslation('common');

  const refreshAgentList = useHomeStore((s) => s.refreshAgentList);
  const [refreshMessages, refreshTopics] = useChatStore((s) => [s.refreshMessages, s.refreshTopic]);

  const [duration, setDuration] = useState(0);
  const [importState, setImportState] = useState(ImportStage.Start);

  const [fileUploadingState, setUploadingState] = useState<ImportFileUploadState | undefined>();
  const [importError, setImportError] = useState<ErrorShape | undefined>();
  const [importResults, setImportResults] = useState<ImportResults | undefined>();
  const [showImportModal, setShowImportModal] = useState(false);
  const [importPgData, setImportPgData] = useState<ImportPgDataStructure | undefined>(undefined);
  const [hasConfigError, setHasConfigError] = useState(false);

  // Keeps the import modal in place on a bad file so the retry stays one click
  // away; the reason itself is transient and belongs to the toast.
  const handleFile = useCallback(
    async (file: File) => {
      const result = await parseConfigFile(file);

      if (!result.success) {
        setHasConfigError(true);
        toast.error({
          description:
            result.reason === 'unsupportedFormat'
              ? t('importModal.error.unsupportedFormat')
              : result.error,
          title: t('importModal.error.invalidConfig'),
        });
        return;
      }

      setHasConfigError(false);
      setImportPgData(result.data);
      setShowImportModal(true);
    },
    [t],
  );

  const dataSource = useMemo(() => {
    if (!importResults) return;

    const { type, ...res } = importResults;

    if (type === 'settings') return;

    return Object.entries(res)
      .filter(([, v]) => !!v)
      .map(([item, value]: [string, ImportResult]) => ({
        added: value.added,
        error: value.errors,
        skips: value.skips,
        title: item,
        updated: value.updated || 0,
      }));
  }, [importResults]);

  const isFinished = importState === ImportStage.Success || importState === ImportStage.Error;

  const closeModal = useCallback(() => {
    setImportState(ImportStage.Finished);
    setImportResults(undefined);
    setImportError(undefined);
    setUploadingState(undefined);

    onFinishImport?.();
  }, [onFinishImport]);

  const content = useMemo(() => {
    switch (importState) {
      case ImportStage.Preparing: {
        return (
          <Center gap={24} padding={40}>
            <DataLoading />
            <p>{t('importModal.preparing')}</p>
          </Center>
        );
      }

      case ImportStage.Importing: {
        return (
          <Center gap={24} padding={40}>
            <DataLoading />
            <p>{t('importModal.loading')}</p>
          </Center>
        );
      }

      case ImportStage.Uploading: {
        return (
          <Center gap={24} padding={40}>
            <FileUploading
              progress={fileUploadingState?.progress}
              restTime={fileUploadingState?.restTime}
              speed={fileUploadingState?.speed}
            />
          </Center>
        );
      }

      case ImportStage.Success: {
        return (
          <Center gap={24} paddingInline={16}>
            <SuccessResult dataSource={dataSource} duration={duration} onClickFinish={closeModal} />
          </Center>
        );
      }
      case ImportStage.Error: {
        return (
          <Center gap={24} paddingBlock={24} paddingInline={0}>
            <ImportError error={importError} onClick={closeModal} />
          </Center>
        );
      }

      default: {
        return undefined;
      }
    }
  }, [closeModal, dataSource, duration, fileUploadingState, importError, importState, t]);

  return (
    <>
      <DataStyleModal
        icon={ImportIcon}
        title={t('importModal.title')}
        width={isFinished ? 600 : 400}
        open={
          hasConfigError ||
          (importState !== ImportStage.Start && importState !== ImportStage.Finished)
        }
        onOpenChange={(open) => {
          if (!open) setHasConfigError(false);
        }}
      >
        {hasConfigError ? (
          <Center gap={24} padding={40}>
            <Upload
              accept={'application/json'}
              className={stylex.props(styles.wrapper).className}
              maxCount={1}
              onFiles={([file]) => handleFile(file)}
            >
              <Button>{t('importModal.error.selectAnotherFile')}</Button>
            </Upload>
          </Center>
        ) : (
          content
        )}
      </DataStyleModal>
      <Upload
        accept={'application/json'}
        className={stylex.props(styles.wrapper).className}
        maxCount={1}
        onFiles={([file]) => handleFile(file)}
      >
        {/* a very hackable solution: add a pseudo before to have a large hot zone */}
        <div {...stylex.props(styles.children)}>{children}</div>
      </Upload>
      {importPgData && (
        <ImportPreviewModal
          importData={importPgData}
          open={showImportModal}
          onOpenChange={setShowImportModal}
          onConfirm={async (overwriteExisting) => {
            setImportState(ImportStage.Preparing);

            await importService.importPgData(importPgData, {
              callbacks: {
                onError: (error) => {
                  setImportError(error);
                },
                onFileUploading: (state) => {
                  setUploadingState(state);
                },
                onStageChange: (stage) => {
                  setImportState(stage);
                },
                onSuccess: (data, duration) => {
                  if (data) setImportResults(data);
                  setDuration(duration);
                },
              },
              overwriteExisting,
            });

            await refreshAgentList();
            await refreshMessages();
            await refreshTopics();
          }}
        />
      )}
    </>
  );
});

export default DataImporter;
