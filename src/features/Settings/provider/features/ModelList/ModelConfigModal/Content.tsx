'use client';

import { type FormInstance } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import { memo } from 'react';

import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import ModelConfigForm from '../CreateNewModelModal/Form';

interface ModelConfigContentProps {
  id: string;
  onFormReady: (instance: FormInstance) => void;
  preferencesOnly?: boolean;
  showDeployName?: boolean;
}

const ModelConfigContent = memo<ModelConfigContentProps>(
  ({ id, preferencesOnly, showDeployName, onFormReady }) => {
    const model = useAiInfraStore(aiModelSelectors.getAiModelById(id), isEqual);
    const provider = useAiInfraStore((s) => s.activeAiProvider);

    return (
      <ModelConfigForm
        idEditable={false}
        initialValues={model}
        preferencesOnly={preferencesOnly}
        provider={provider}
        showDeployName={showDeployName}
        type={model?.type}
        onFormInstanceReady={onFormReady}
      />
    );
  },
);

export default ModelConfigContent;
