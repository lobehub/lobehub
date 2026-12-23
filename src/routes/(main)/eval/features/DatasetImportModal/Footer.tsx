'use client';

import { Button, ModalFooter } from '@lobehub/ui';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

interface FooterProps {
  canImport: boolean;
  importing: boolean;
  onImport: () => void;
  onPrev: () => void;
}

const DatasetImportFooter: FC<FooterProps> = ({ canImport, importing, onImport, onPrev }) => {
  const { t } = useTranslation('eval');
  return (
    <ModalFooter>
      <Button disabled={importing} onClick={onPrev}>
        {t('dataset.import.prev')}
      </Button>
      <Button disabled={!canImport} loading={importing} variant="primary" onClick={onImport}>
        {t('dataset.import.confirm')}
      </Button>
    </ModalFooter>
  );
};

export default DatasetImportFooter;
