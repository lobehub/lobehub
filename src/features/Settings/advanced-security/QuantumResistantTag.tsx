import { Tag, Tooltip } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

/** For a key that signs with ML-DSA. It says nothing about encryption: these keys only sign. */
const QuantumResistantTag = () => {
  const { t } = useTranslation('setting');
  return (
    <Tooltip title={t('deviceSecurity.quantumResistant.desc')}>
      <Tag>{t('deviceSecurity.quantumResistant.title')}</Tag>
    </Tooltip>
  );
};

export default QuantumResistantTag;
